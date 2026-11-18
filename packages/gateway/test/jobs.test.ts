import { describe, expect, test } from 'vitest'
import { JOBS, MIN_RETENTION_DAYS, runJobs, type Job, type JobDeps } from '../src/jobs'
import { setSetting } from '../src/settings'
import { makeDeps } from './helpers'

const MIN = 60_000
const DAY = 24 * 60 * MIN

const setup = async () => {
  const ctx = await makeDeps()
  const deps: JobDeps = { ...ctx.deps, emailFrom: null }
  return { ...ctx, deps }
}
const lockRow = (deps: JobDeps, name: string) => deps.db.selectFrom('job_runs').selectAll().where('name', '=', name).executeTakeFirst()
const counting = (log: string[], name: string, everyMs: number, fail?: Error): Job => ({
  name, everyMs, run: async () => { log.push(name); if (fail) throw fail },
})

describe('runJobs schedule', () => {
  test('the first call runs all four jobs', async () => {
    const { deps } = await setup()
    const r = await runJobs(deps)
    expect(Object.keys(r).sort()).toEqual(['alerts', 'catalog-sync', 'retention', 'retire-keys'])
    for (const v of Object.values(r)) expect(v).toEqual({ ran: true, ok: true })
  })

  test('a second call a minute later runs none', async () => {
    const { deps, advance } = await setup()
    await runJobs(deps)
    advance(MIN)
    const r = await runJobs(deps)
    expect(Object.values(r).every((v) => v.ran === false)).toBe(true)
  })

  test('after 5 minutes only alerts runs', async () => {
    const { deps, advance } = await setup()
    await runJobs(deps)
    advance(5 * MIN)
    const r = await runJobs(deps)
    expect(Object.entries(r).filter(([, v]) => v.ran).map(([k]) => k)).toEqual(['alerts'])
  })

  test('JOBS lists the four jobs with the planned intervals', () => {
    const by = Object.fromEntries(JOBS.map((j) => [j.name, j.everyMs]))
    expect(by).toEqual({ 'catalog-sync': 6 * 60 * MIN, alerts: 5 * MIN, 'retire-keys': DAY, retention: DAY })
  })
})

describe('runJobs lock', () => {
  test('a held lock skips the job', async () => {
    const { deps } = await setup()
    const log: string[] = []
    const jobs = [counting(log, 'a', MIN)]
    await deps.db.insertInto('job_runs').values({ name: 'a', last_run: 0, locked_until: deps.now() + 5 * MIN }).execute()
    const r = await runJobs(deps, undefined, jobs)
    expect(r.a).toEqual({ ran: false })
    expect(log).toEqual([])
  })

  test('an expired lock is taken', async () => {
    const { deps } = await setup()
    const log: string[] = []
    await deps.db.insertInto('job_runs').values({ name: 'a', last_run: 0, locked_until: deps.now() - 1 }).execute()
    const r = await runJobs(deps, undefined, [counting(log, 'a', MIN)])
    expect(r.a).toEqual({ ran: true, ok: true })
    expect(log).toEqual(['a'])
  })

  test('the lock is released after a run, and after a throw', async () => {
    const { deps } = await setup()
    const log: string[] = []
    await runJobs(deps, undefined, [counting(log, 'a', MIN), counting(log, 'b', MIN, new Error('x'))])
    expect((await lockRow(deps, 'a'))!.locked_until).toBeLessThan(deps.now())
    expect((await lockRow(deps, 'b'))!.locked_until).toBeLessThan(deps.now())
  })

  test('two calls at the same time run a job once', async () => {
    const { deps } = await setup()
    const log: string[] = []
    const slow: Job = { name: 'a', everyMs: MIN, run: async () => { log.push('a'); await new Promise((r) => setTimeout(r, 20)) } }
    await Promise.all([runJobs(deps, undefined, [slow]), runJobs(deps, undefined, [slow])])
    expect(log).toEqual(['a'])
  })

  test('a lock taken over during the run is not released, and last_run is still saved', async () => {
    const { deps } = await setup()
    const takeOver: Job = {
      name: 'a', everyMs: MIN,
      run: async () => { await deps.db.updateTable('job_runs').set({ locked_until: deps.now() + 99 }).where('name', '=', 'a').execute() },
    }
    await runJobs(deps, undefined, [takeOver])
    const row = (await lockRow(deps, 'a'))!
    expect(row.locked_until).toBe(deps.now() + 99)
    expect(row.last_run).toBe(deps.now())
  })

  test('the lock lasts 10 minutes', async () => {
    const { deps } = await setup()
    let during = 0
    const probe: Job = { name: 'a', everyMs: MIN, run: async () => { during = (await lockRow(deps, 'a'))!.locked_until } }
    await runJobs(deps, undefined, [probe])
    expect(during).toBe(deps.now() + 10 * MIN)
  })
})

describe('runJobs errors and only', () => {
  test('a throwing job does not stop the others and stores only the error name', async () => {
    const { deps } = await setup()
    const log: string[] = []
    const boom = Object.assign(new TypeError('secret sk-123 in message'), {})
    const r = await runJobs(deps, undefined, [counting(log, 'a', MIN, boom), counting(log, 'b', MIN)])
    expect(r.a).toEqual({ ran: true, ok: false, error: 'TypeError' })
    expect(r.b).toEqual({ ran: true, ok: true })
    expect(JSON.stringify(r)).not.toContain('sk-123')
    expect((await lockRow(deps, 'a'))!.last_run).toBe(deps.now())
  })

  test('a thrown value that is not an Error is recorded as Error', async () => {
    const { deps } = await setup()
    const odd: Job = { name: 'a', everyMs: MIN, run: async () => { throw 'plain text with a secret' } }
    const r = await runJobs(deps, undefined, [odd])
    expect(r.a).toEqual({ ran: true, ok: false, error: 'Error' })
  })

  test("only: ['retention'] runs it now, ignoring last_run", async () => {
    const { deps, advance } = await setup()
    await runJobs(deps)
    advance(MIN)
    const r = await runJobs(deps, ['retention'])
    expect(r).toEqual({ retention: { ran: true, ok: true } })
  })

  test('only does not ignore a held lock', async () => {
    const { deps } = await setup()
    await deps.db.insertInto('job_runs').values({ name: 'retention', last_run: 0, locked_until: deps.now() + MIN }).execute()
    const r = await runJobs(deps, ['retention'])
    expect(r.retention).toEqual({ ran: false })
  })
})

const logRow = (id: string, time: number) => ({
  id, time, latency_ms: 1, status: 'ok', request_id: null, namespace: null, tier: null, purpose: null,
  actor_type: null, actor_id: null, owner_id: null, token_id: null, provider: null, provider_key_label: null, model: null,
  attempts: '[]', attempt_count: 1, input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_usd: 0, cost_source: 'computed',
  error_code: null, metadata: null,
}) as never
const event = (id: string, time: number) => ({ id, time, state_key: 's', rule_id: null, kind: 'breach', scope: 'all', value: 1, threshold: 1, emailed: 0, email_error: null }) as never

describe('retention job', () => {
  const seedRows = async (deps: JobDeps) => {
    const now = deps.now()
    await deps.db.insertInto('call_logs').values([logRow('old', now - 401 * DAY), logRow('new', now - 399 * DAY)]).execute()
    await deps.db.insertInto('alert_events').values([event('old', now - 401 * DAY), event('new', now - 399 * DAY)]).execute()
    await deps.db.insertInto('request_ids').values([
      { token_id: 't', request_id: 'old', time: now - 25 * 60 * MIN },
      { token_id: 't', request_id: 'new', time: now - 23 * 60 * MIN },
    ]).execute()
  }
  const ids = async (deps: JobDeps) => ({
    logs: (await deps.db.selectFrom('call_logs').select('id').execute()).map((r) => r.id),
    events: (await deps.db.selectFrom('alert_events').select('id').execute()).map((r) => r.id),
    reqs: (await deps.db.selectFrom('request_ids').select('request_id').execute()).map((r) => r.request_id),
  })
  const only = (deps: JobDeps) => runJobs(deps, ['retention'])

  test('deletes old rows of the three tables and keeps new ones', async () => {
    const { deps } = await setup()
    await seedRows(deps)
    await only(deps)
    expect(await ids(deps)).toEqual({ logs: ['new'], events: ['new'], reqs: ['new'] })
  })

  test('a changed logs.retention_days is used', async () => {
    const { deps } = await setup()
    await seedRows(deps)
    await setSetting(deps.db, 'logs.retention_days', 500, deps.now())
    await only(deps)
    expect((await ids(deps)).logs.sort()).toEqual(['new', 'old'])
    await setSetting(deps.db, 'logs.retention_days', 30, deps.now())
    await runJobs(deps, ['retention'])
    expect(await ids(deps)).toMatchObject({ logs: [], events: [] })
  })

  test('a saved value below the floor is raised to it', async () => {
    const { deps } = await setup()
    const now = deps.now()
    expect(MIN_RETENTION_DAYS).toBe(32)
    await deps.db.insertInto('call_logs').values([logRow('d20', now - 20 * DAY), logRow('d40', now - 40 * DAY)]).execute()
    await setSetting(deps.db, 'logs.retention_days', 1, now)
    await only(deps)
    expect((await ids(deps)).logs).toEqual(['d20'])
  })

  test('a bad retention value falls back to the default', async () => {
    const { deps } = await setup()
    await seedRows(deps)
    await setSetting(deps.db, 'logs.retention_days', -5 as never, deps.now())
    await only(deps)
    expect((await ids(deps)).logs).toEqual(['new'])
  })
})

describe('retire-keys job', () => {
  test('only draining keys past their time become retired', async () => {
    const { deps } = await setup()
    const now = deps.now()
    const k = (id: string, status: string, drain_until: number | null) => ({ id, provider: 'openrouter', label: id, ciphertext: 'c', wrapped_key: 'w', last4: '1234', status, drain_until, created_at: now }) as never
    await deps.db.insertInto('provider_keys').values([
      k('past', 'draining', now - 1), k('exact', 'draining', now), k('future', 'draining', now + MIN), k('open', 'draining', null),
      k('active', 'active', now - 1), k('gone', 'retired', now - 1),
    ]).execute()
    await runJobs(deps, ['retire-keys'])
    const rows = await deps.db.selectFrom('provider_keys').select(['id', 'status']).orderBy('id').execute()
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
      active: 'active', exact: 'retired', future: 'draining', gone: 'retired', open: 'draining', past: 'retired',
    })
  })
})
