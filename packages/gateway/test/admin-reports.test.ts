import { expect, test } from 'vitest'
import { overview, parseFilter } from '../src/admin/reports'
import { csvCell, MAX_PEOPLE, reportRoutes } from '../src/admin/routes-reports'
import type { CallLogRow } from '../src/db/types'
import { addUser, client, signedIn } from './admin-helpers'
import { measure } from '../src/spend'
import { makeDeps, seed } from './helpers'

const HOUR = 3_600_000
const DAY = 86_400_000

const setup = async () => {
  const ctx = await makeDeps()
  await seed(ctx.deps)
  const c = await signedIn(ctx.deps)
  const now = ctx.deps.now()
  let n = 0
  const add = async (over: Partial<CallLogRow> = {}) => {
    n += 1
    const row: CallLogRow = {
      id: `log${String(n).padStart(4, '0')}`, time: now - HOUR, latency_ms: 100, status: 'ok',
      request_id: `req-${n}`, namespace: 'billing.invoice', tier: 'fast', purpose: 'summary',
      actor_type: 'human', actor_id: 'u1', owner_id: null, token_id: null,
      provider: 'openrouter', provider_key_label: 'main', model: 'openrouter/a',
      attempts: '[]', attempt_count: 1, rule_id: null, rule_hits: null,
      input_tokens: 10, output_tokens: 5, cached_tokens: 0, cost_usd: 1, cost_source: 'computed',
      error_code: null, metadata: null, ...over,
    }
    await ctx.deps.db.insertInto('call_logs').values(row).execute()
    return row
  }
  const ids = async (path: string) => ((await (await c.get(path)).json()) as any).rows.map((r: any) => r.id).sort() as string[]
  return { ...ctx, c, now, add, ids }
}

test('each filter alone', async () => {
  const { add, ids } = await setup()
  const a = await add({ namespace: 'billing.invoice', actor_id: 'u1', owner_id: 'o1', provider: 'openrouter', model: 'm1', tier: 'fast', status: 'ok' })
  const b = await add({ namespace: 'billing', actor_id: 'u2', provider: 'anthropic', model: 'm2', tier: 'smart', status: 'failed', rule_hits: '[{"rule":"x"}]' })
  const c = await add({ namespace: 'billingx', actor_id: 'u3', status: 'rejected' })
  await add({ namespace: 'support.chat', time: 1_000 }) // outside the default span
  expect(await ids('/logs')).toEqual([a.id, b.id, c.id])
  expect(await ids('/logs?namespace=billing')).toEqual([a.id, b.id])
  expect(await ids('/logs?namespace_exact=billing')).toEqual([b.id])
  expect(await ids('/logs?actor=u2')).toEqual([b.id])
  expect(await ids('/logs?owner=o1')).toEqual([a.id])
  expect(await ids('/logs?provider=anthropic')).toEqual([b.id])
  expect(await ids('/logs?model=m1')).toEqual([a.id])
  expect(await ids('/logs?tier=smart')).toEqual([b.id])
  expect(await ids('/logs?status=rejected')).toEqual([c.id])
  expect(await ids('/logs?flagged=1')).toEqual([b.id])
  expect(await ids('/logs?q=req-1')).toEqual([a.id])
  expect(await ids('/logs?from=0&to=2000')).toHaveLength(1)
})

test('two filters together', async () => {
  const { add, ids } = await setup()
  const a = await add({ namespace: 'billing.invoice', provider: 'openrouter', status: 'ok' })
  await add({ namespace: 'billing.invoice', provider: 'anthropic', status: 'ok' })
  await add({ namespace: 'support', provider: 'openrouter', status: 'ok' })
  expect(await ids('/logs?namespace=billing&provider=openrouter')).toEqual([a.id])
})

test('q matches request_id, purpose and error_code, and is capped at 100 characters', async () => {
  const { add, ids, c } = await setup()
  const a = await add({ request_id: 'abc', purpose: 'p', error_code: null })
  const b = await add({ request_id: 'zzz', purpose: 'Refund summary', error_code: null })
  const d = await add({ request_id: 'yyy', purpose: 'p', error_code: 'provider_down' })
  expect(await ids('/logs?q=abc')).toEqual([a.id])
  expect(await ids('/logs?q=refund')).toEqual([b.id])
  expect(await ids('/logs?q=provider_d')).toEqual([d.id])
  expect((await c.get(`/logs?q=${'a'.repeat(101)}`)).status).toBe(400)
})

test('q cannot inject SQL wildcards', async () => {
  const { add, ids } = await setup()
  const a = await add({ purpose: '100% sure_thing' })
  await add({ purpose: 'plain' })
  expect(await ids('/logs?q=%25')).toEqual([a.id])
  expect(await ids('/logs?q=_')).toEqual([a.id])
  expect(await ids('/logs?q=%25%25')).toEqual([])
  expect(await ids('/logs?q=' + encodeURIComponent("' OR 1=1 --"))).toEqual([])
  expect(await ids('/logs?q=' + encodeURIComponent('!'))).toEqual([])
})

test('paging with a cursor returns every row once, newest first', async () => {
  const { add, c, now } = await setup()
  const made: string[] = []
  for (let i = 0; i < 7; i++) made.push((await add({ time: now - Math.floor(i / 2) * 1000 })).id) // pairs share a time
  const seen: string[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    const res = await c.get(`/logs?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    const body = await res.json() as any
    for (const r of body.rows) {
      seen.push(r.id)
      expect(r).not.toHaveProperty('metadata')
      expect(r).not.toHaveProperty('attempts')
    }
    cursor = body.nextCursor
    pages++
  } while (cursor)
  expect(pages).toBe(3)
  expect(seen).toHaveLength(7)
  expect(new Set(seen)).toEqual(new Set(made))
  // Newest first: made[0..1] share the newest time, then the next pair, and so on.
  expect(seen.slice(0, 2).sort()).toEqual(made.slice(0, 2).sort())
  expect(seen[6]).toBe(made[6])
})

test('limit and cursor are checked', async () => {
  const { c } = await setup()
  expect((await c.get('/logs?limit=0')).status).toBe(400)
  expect((await c.get('/logs?limit=201')).status).toBe(400)
  expect((await c.get('/logs?limit=x')).status).toBe(400)
  expect((await c.get('/logs?cursor=garbage')).status).toBe(400)
  expect((await c.get('/logs?limit=200')).status).toBe(200)
})

test('span limit, bad times, bad status', async () => {
  const { c, now } = await setup()
  expect((await c.get(`/logs?from=${now - 401 * DAY}&to=${now}`)).status).toBe(400)
  expect((await c.get(`/logs?from=${now - 400 * DAY}&to=${now}`)).status).toBe(200)
  expect((await c.get(`/logs?from=${now}&to=${now - 1000}`)).status).toBe(400)
  expect((await c.get('/logs?from=abc')).status).toBe(400)
  expect((await c.get('/logs?status=nope')).status).toBe(400)
  const res = await c.get('/overview?from=0')
  expect(res.status).toBe(400)
  expect(((await res.json()) as any).error.code).toBe('invalid_input')
})

test('one log row has attempts, metadata and rule_hits parsed', async () => {
  const { c, add } = await setup()
  const r = await add({ attempts: '[{"model":"a","status":"failed"}]', metadata: '{"k":1}', rule_hits: '[{"rule":"x"}]' })
  const body = await (await c.get(`/logs/${r.id}`)).json() as any
  expect(body.attempts).toEqual([{ model: 'a', status: 'failed' }])
  expect(body.metadata).toEqual({ k: 1 })
  expect(body.rule_hits).toEqual([{ rule: 'x' }])
  expect((await c.get('/logs/nope')).status).toBe(404)
})

test('overview: totals, hour buckets, other group, top lists', async () => {
  const { c, add, now } = await setup()
  const t0 = Math.floor(now / HOUR) * HOUR
  // Ten namespaces, spend 10..1. The top 8 get their own series line, the rest become "other".
  for (let i = 0; i < 10; i++) await add({ namespace: `ns${i}`, time: t0 + 1000, cost_usd: 10 - i, model: i === 0 ? 'm-big' : 'm-small' })
  await add({ namespace: 'ns0', time: t0 - HOUR + 5, cost_usd: 0.5, status: 'failed', attempt_count: 2, actor_id: 'u2' })
  await add({ namespace: 'ns0', time: t0 + 2000, cost_usd: 0, status: 'rejected', provider: null, model: null, actor_id: null })
  const body = await (await c.get(`/overview?from=${t0 - 2 * HOUR}&to=${t0 + HOUR}`)).json() as any
  expect(body.totals).toEqual({ spend: 55.5, calls: 11, errors: 2, fallbacks: 1, rejected: 1, spendWithoutRuleChecks: 55.5 })
  const hour = (n: number) => t0 + n * HOUR
  const s = (bucket: number, namespace: string) => body.series.find((x: any) => x.bucket === bucket && x.namespace === namespace)
  expect(s(hour(0), 'ns0')).toEqual({ bucket: hour(0), namespace: 'ns0', spend: 10, calls: 1 })
  expect(s(hour(-1), 'ns0')).toEqual({ bucket: hour(-1), namespace: 'ns0', spend: 0.5, calls: 1 })
  expect(s(hour(0), 'other')).toEqual({ bucket: hour(0), namespace: 'other', spend: 3, calls: 2 })
  expect(s(hour(0), 'ns8')).toBeUndefined()
  expect(new Set(body.series.map((x: any) => x.namespace)).size).toBe(9)
  expect(body.topNamespaces).toHaveLength(10)
  expect(body.topNamespaces[0]).toEqual({ namespace: 'ns0', spend: 10.5, calls: 2 })
  expect(body.topActors[0]).toEqual({ actor: 'u1', spend: 55, calls: 10 })
  expect(body.topActors.map((a: any) => a.actor)).not.toContain(null)
  expect(body.topModels[0]).toEqual({ model: 'm-small', spend: 45, calls: 9 })
  expect(body.topModels[1]).toEqual({ model: 'm-big', spend: 10, calls: 1 })
  expect(body.localUsage).toEqual([])
})

test('overview: day buckets for spans over 2 days', async () => {
  const { c, add, now } = await setup()
  const d0 = Math.floor(now / DAY) * DAY
  await add({ time: d0 - 3 * DAY + HOUR, cost_usd: 2 })
  await add({ time: d0 - 3 * DAY + 5 * HOUR, cost_usd: 3 })
  await add({ time: d0 - DAY, cost_usd: 4 })
  const body = await (await c.get(`/overview?from=${d0 - 4 * DAY}&to=${d0 + DAY}`)).json() as any
  expect(body.series).toEqual([
    { bucket: d0 - 3 * DAY, namespace: 'billing.invoice', spend: 5, calls: 2 },
    { bucket: d0 - DAY, namespace: 'billing.invoice', spend: 4, calls: 1 },
  ])
  // Exactly 2 days is still hourly.
  const two = await (await c.get(`/overview?from=${d0 - DAY}&to=${d0 + DAY}`)).json() as any
  expect(two.series[0].bucket).toBe(d0 - DAY)
  expect(two.series[0].spend).toBe(4)
  const hourly = await (await c.get(`/overview?from=${d0 - 3 * DAY}&to=${d0 - 3 * DAY + 2 * DAY}`)).json() as any
  expect(hourly.series.map((x: any) => x.bucket)).toEqual([d0 - 3 * DAY + HOUR, d0 - 3 * DAY + 5 * HOUR])
})

test('overview: empty database gives zeros', async () => {
  const { c } = await setup()
  const body = await (await c.get('/overview')).json() as any
  expect(body.totals).toEqual({ spend: 0, calls: 0, errors: 0, fallbacks: 0, rejected: 0, spendWithoutRuleChecks: 0 })
  expect(body.series).toEqual([])
  expect(body.agentsByOwner).toEqual([])
  expect(body.ruleChecks).toEqual({ spend: 0, calls: 0 })
})

test('overview: agentsByOwner', async () => {
  const { c, add, deps } = await setup()
  await addUser(deps, 'u2', 'engineer', 'bob@example.com')
  await add({ actor_type: 'agent', actor_id: 'agentA', owner_id: 'u1', cost_usd: 2 })
  await add({ actor_type: 'agent', actor_id: 'agentA', owner_id: 'u1', cost_usd: 1 })
  await add({ actor_type: 'agent', actor_id: 'agentB', owner_id: 'u1', cost_usd: 1 })
  await add({ actor_type: 'agent', actor_id: 'agentC', owner_id: 'u2', cost_usd: 9 })
  await add({ actor_type: 'agent', actor_id: 'agentD', owner_id: 'gone', cost_usd: 0.5 })
  await add({ actor_type: 'human', actor_id: 'u1', owner_id: null, cost_usd: 100 })
  const body = await (await c.get('/overview')).json() as any
  expect(body.agentsByOwner).toEqual([
    { owner: 'u1', email: 'ada@example.com', spend: 104, calls: 4, agents: 2, ownCalls: 1, ownSpend: 100 },
    { owner: 'u2', email: 'bob@example.com', spend: 9, calls: 1, agents: 1, ownCalls: 0, ownSpend: 0 },
    { owner: 'gone', email: null, spend: 0.5, calls: 1, agents: 1, ownCalls: 0, ownSpend: 0 },
  ])
})

test('overview: agentsByOwner counts rule checks and skips rejected calls', async () => {
  const { c, add } = await setup()
  await add({ actor_type: 'agent', actor_id: 'agentA', owner_id: 'u1', cost_usd: 2 })
  await add({ actor_type: 'agent', actor_id: 'agentA', owner_id: 'u1', cost_usd: 0, status: 'rejected' })
  await add({ actor_type: 'agent', actor_id: 'agentA', owner_id: 'u1', cost_usd: 0.25, namespace: 'gateway.rules' })
  const body = await (await c.get('/overview')).json() as any
  expect(body.agentsByOwner).toEqual([{ owner: 'u1', email: 'ada@example.com', spend: 2.25, calls: 2, agents: 1, ownCalls: 0, ownSpend: 0 }])
})

test('overview: provider rates', async () => {
  const { c, add } = await setup()
  await add({ provider: 'openrouter' })
  await add({ provider: 'openrouter', status: 'failed', attempt_count: 2 })
  await add({ provider: 'openrouter', attempt_count: 3 })
  await add({ provider: 'openrouter', attempt_count: 2 })
  await add({ provider: 'anthropic' })
  await add({ provider: null, status: 'rejected' })
  const body = await (await c.get('/overview')).json() as any
  expect(body.providers).toEqual([
    { provider: 'anthropic', calls: 1, errors: 0, fallbacks: 0, errorRate: 0, fallbackRate: 0, failedAttempts: 0, attemptFailureRate: 0 },
    { provider: 'openrouter', calls: 4, errors: 1, fallbacks: 3, errorRate: 0.25, fallbackRate: 0.75, failedAttempts: 0, attemptFailureRate: 0 },
  ])
  expect(body.attemptsSampled).toBe(false)
})

test('overview: failed attempts per provider come from the attempts column', async () => {
  const { c, add } = await setup()
  await add({
    provider: 'B', attempt_count: 2,
    attempts: JSON.stringify([{ model: 'a', provider: 'A', status: 503, error: 'down' }, { model: 'b', provider: 'B', status: 200 }]),
  })
  const body = await (await c.get('/overview')).json() as any
  expect(body.providers).toEqual([
    { provider: 'A', calls: 0, errors: 0, fallbacks: 0, errorRate: 0, fallbackRate: 0, failedAttempts: 1, attemptFailureRate: 1 },
    { provider: 'B', calls: 1, errors: 0, fallbacks: 1, errorRate: 0, fallbackRate: 1, failedAttempts: 0, attemptFailureRate: 0 },
  ])
  expect(body.attemptsSampled).toBe(false)
})

test('overview: attempts scan stops at the cap, newest rows first, and says so', async () => {
  const { deps, add, now } = await setup()
  const fail = (provider: string) => JSON.stringify([{ model: 'm', provider, status: 500, error: 'x' }])
  await add({ time: now - 3000, attempts: fail('old') })
  await add({ time: now - 2000, attempts: fail('mid') })
  await add({ time: now - 1000, attempts: fail('new') })
  const f = parseFilter({}, now)
  const capped = await overview(deps.db, f, { attemptScanCap: 2 })
  expect(capped.attemptsSampled).toBe(true)
  expect(capped.providers.filter((p) => p.failedAttempts > 0).map((p) => p.provider).sort()).toEqual(['mid', 'new'])
  const exact = await overview(deps.db, f, { attemptScanCap: 3 })
  expect(exact.attemptsSampled).toBe(false)
  expect(exact.providers.filter((p) => p.failedAttempts > 0)).toHaveLength(3)
})

test('overview: totals match measure() for all, one actor and one owner', async () => {
  const { c, add, deps, now } = await setup()
  await add({ actor_id: 'u1', cost_usd: 1 })
  await add({ actor_id: 'u2', cost_usd: 2, status: 'failed' })
  await add({ actor_id: 'u2', cost_usd: 0, status: 'rejected' })
  await add({ actor_id: 'u2', cost_usd: 0.5, status: 'aborted' })
  await add({ actor_id: 'u2', namespace: 'gateway.rules', cost_usd: 0.25 })
  await add({ actor_type: 'agent', actor_id: 'agentA', owner_id: 'o1', cost_usd: 3 })
  await add({ actor_type: 'agent', actor_id: 'agentA', owner_id: 'o1', cost_usd: 0, status: 'rejected' })
  await add({ actor_type: 'agent', actor_id: 'agentA', owner_id: 'o1', namespace: 'gateway.rules', cost_usd: 0.125 })
  await add({ actor_id: 'o1', owner_id: null, cost_usd: 4 })
  await add({ actor_id: 'o9', owner_id: null, cost_usd: 8 })
  const from = now - DAY, to = now + 1
  const cases: [string, Parameters<typeof measure>[1]][] = [
    ['', { type: 'all', value: null }],
    ['&actor=u2', { type: 'actor', value: 'u2' }],
    ['&owner=o1', { type: 'owner', value: 'o1' }],
  ]
  for (const [query, scope] of cases) {
    const body = await (await c.get(`/overview?from=${from}&to=${to}${query}`)).json() as any
    expect(body.totals.spend, query).toBe(await measure(deps.db, scope, 'spend', from, to))
    expect(body.totals.calls, query).toBe(await measure(deps.db, scope, 'calls', from, to))
  }
  const all = await (await c.get(`/overview?from=${from}&to=${to}`)).json() as any
  expect(all.totals).toMatchObject({ rejected: 2, spendWithoutRuleChecks: 18.5 })
})

test('rule-check rows are kept apart', async () => {
  const { c, add, ids } = await setup()
  const real = await add({ cost_usd: 2 })
  const rule = await add({ namespace: 'gateway.rules', cost_usd: 0.25, actor_id: 'u9', model: 'rule-model' })
  await add({ namespace: 'gateway.rules', cost_usd: 0.25 })
  const body = await (await c.get('/overview')).json() as any
  expect(body.totals).toMatchObject({ spend: 2.5, calls: 3, spendWithoutRuleChecks: 2 })
  expect(body.ruleChecks).toEqual({ spend: 0.5, calls: 2 })
  expect(body.topNamespaces.map((x: any) => x.namespace)).toEqual(['billing.invoice'])
  expect(body.topActors.find((x: any) => x.actor === 'u9')).toEqual({ actor: 'u9', spend: 0.25, calls: 1 })
  expect(body.topModels.map((x: any) => x.model)).not.toContain('rule-model')
  expect(await ids('/logs')).toEqual([real.id])
  expect(await ids('/logs?namespace=gateway')).toEqual([])
  expect((await ids('/logs?namespace_exact=gateway.rules')).length).toBe(2)
  expect(await ids('/logs?namespace=gateway.rules')).toContain(rule.id)
  const filters = await (await c.get('/filters')).json() as any
  expect(filters.namespaces).toEqual(['billing.invoice'])
  const named = await (await c.get('/overview?namespace_exact=gateway.rules')).json() as any
  expect(named.totals).toMatchObject({ spend: 0.5, calls: 2 })
})

test('filters lists distinct values from the last 90 days', async () => {
  const { c, add, now } = await setup()
  await add({ namespace: 'a', actor_id: 'x', owner_id: 'o', provider: 'p1', model: 'm1' })
  await add({ namespace: 'a', actor_id: 'x', provider: 'p1', model: 'm1' })
  await add({ namespace: 'b', actor_id: 'y', provider: 'p2', model: 'm2' })
  await add({ namespace: 'old', actor_id: 'z', provider: 'p9', model: 'm9', time: now - 91 * DAY })
  expect(await (await c.get('/filters')).json()).toEqual({
    namespaces: ['a', 'b'], actors: ['x', 'y'], owners: ['o'], providers: ['p1', 'p2'], models: ['m1', 'm2'],
  })
})

test('CSV: header, quoting, formula guard', async () => {
  const { c, add } = await setup()
  await add({ purpose: 'say "hi", ok\nnext', error_code: null })
  await add({ purpose: '=SUM(A1)', error_code: '+1' })
  await add({ purpose: '-2', error_code: '@x' })
  const res = await c.get('/logs.csv')
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('text/csv')
  expect(res.headers.get('content-disposition')).toContain('attachment')
  const text = await res.text()
  const lines = text.split('\r\n')
  expect(lines[0]).toBe(
    'id,time,status,request_id,namespace,tier,purpose,actor_type,actor_id,owner_id,token_id,provider,provider_key_label,model,latency_ms,attempt_count,rule_id,rule_hits,input_tokens,output_tokens,cached_tokens,cost_usd,cost_source,error_code',
  )
  expect(lines[0]!.split(',')).toEqual(expect.arrayContaining(['id', 'time', 'namespace', 'purpose', 'cost_usd']))
  expect(lines[0]!.split(',')).not.toContain('metadata')
  expect(lines[0]!.split(',')).not.toContain('attempts')
  expect(text).toContain(',"say ""hi"", ok\nnext",')
  expect(text).toContain("'=SUM(A1)")
  expect(text).toContain("'+1")
  expect(text).toContain("'-2")
  expect(text).toContain("'@x")
})

test('csvCell: exact output', () => {
  expect(csvCell('say "hi", ok\nnext')).toBe('"say ""hi"", ok\nnext"')
  expect(csvCell('\tx')).toBe("'\tx")
  expect(csvCell('\rx')).toBe('"\'\rx"')
  expect(csvCell(-5)).toBe('-5')
  expect(csvCell(null)).toBe('')
})

test('CSV: filters apply and the row cap holds', async () => {
  const { deps, add, now } = await setup()
  for (let i = 0; i < 5; i++) await add({ namespace: i < 3 ? 'keep' : 'drop', time: now - i * 1000 })
  const c = await signedIn(deps, 'ada@example.com', { adminRoutes: [reportRoutes(deps, { csvRowCap: 2 })] })
  const full = (await (await c.get('/logs.csv')).text()).trimEnd().split('\r\n')
  expect(full).toHaveLength(1 + 2)
  expect((await c.get('/logs.csv')).headers.get('x-gw-truncated')).toBe('1')
  expect((await c.get('/logs.csv?namespace=drop')).headers.get('x-gw-truncated')).toBeNull() // 2 rows, cap 2
  const filtered = (await (await c.get('/logs.csv?namespace=keep')).text()).trimEnd().split('\r\n')
  expect(filtered).toHaveLength(1 + 2)
  const uncapped = (await (await (await signedIn(deps)).get('/logs.csv?namespace=keep')).text()).trimEnd().split('\r\n')
  expect(uncapped).toHaveLength(1 + 3)
  expect((await (await signedIn(deps)).get('/logs.csv')).headers.get('x-gw-truncated')).toBeNull()
})

test('CSV: more rows than one page chunk all come out once', async () => {
  const { c, add } = await setup()
  for (let i = 0; i < 12; i++) await add({ time: 1_700_000_000_000 - 1000 - (i % 3) })
  const lines = (await (await c.get('/logs.csv')).text()).trimEnd().split('\r\n')
  expect(lines).toHaveLength(13)
  expect(new Set(lines.slice(1).map((l) => l.split(',')[0])).size).toBe(12)
})

test('roles: no session, viewer and engineer read, every route', async () => {
  const { deps, add } = await setup()
  const row = await add()
  await addUser(deps, 'v1', 'viewer')
  await addUser(deps, 'e1', 'engineer')
  const paths = ['/logs', `/logs/${row.id}`, '/logs.csv', '/overview', '/filters']
  const none = client(deps)
  for (const p of paths) {
    const res = await none.get(p)
    expect(res.status, p).toBe(401)
    expect(((await res.json()) as any).error.code).toBe('not_signed_in')
  }
  for (const email of ['v1@example.com', 'e1@example.com']) {
    const c = await signedIn(deps, email)
    for (const p of paths) expect((await c.get(p)).status, `${email} ${p}`).toBe(200)
  }
})

test('people: id and name only, for viewers and up, capped', async () => {
  const { deps } = await setup()
  await addUser(deps, 'v1', 'viewer')
  await addUser(deps, 'u-mira', 'engineer', 'mira@example.com')
  expect((await client(deps).get('/people')).status).toBe(401)
  const c = await signedIn(deps, 'v1@example.com')
  const res = await c.get('/people')
  expect(res.status).toBe(200)
  const body = (await res.json()) as { people: Record<string, unknown>[] }
  const mira = body.people.find((p) => p.id === 'u-mira')
  expect(mira).toEqual({ id: 'u-mira', name: 'u-mira' })
  for (const p of body.people) expect(Object.keys(p).sort()).toEqual(['id', 'name'])
  expect(JSON.stringify(body)).not.toContain('@')

  for (let i = 0; i < MAX_PEOPLE + 5; i++) await addUser(deps, `p${String(i).padStart(4, '0')}`, 'viewer')
  expect(((await (await c.get('/people')).json()) as { people: unknown[] }).people).toHaveLength(MAX_PEOPLE)
})

test('overview gives the span before this one for "vs previous"', async () => {
  const { deps, now, add } = await setup()
  const from = now - 2 * DAY, to = now
  await add({ time: now - HOUR, cost_usd: 3, namespace: 'billing' })
  await add({ time: now - 3 * DAY, cost_usd: 2, namespace: 'billing' })           // previous span
  await add({ time: now - 3 * DAY, cost_usd: 5, namespace: 'support' })           // previous span, filtered out below
  await add({ time: now - 3 * DAY, cost_usd: 0, namespace: 'billing', status: 'failed' })
  await add({ time: now - 5 * DAY, cost_usd: 9, namespace: 'billing' })           // older than the previous span
  const o = await overview(deps.db, parseFilter({ from: String(from), to: String(to), namespace: 'billing' }, now))
  expect(o.totals.spend).toBe(3)
  expect(o.previous.from).toBe(from - 2 * DAY)
  expect(o.previous.to).toBe(from)
  expect(o.previous.totals).toMatchObject({ spend: 2, calls: 2, errors: 1 })
  expect(o.previous.series).toHaveLength(1)
  expect(o.previous.series[0]).toMatchObject({ spend: 2, calls: 2 })
})

test('overview series: calls with no namespace get their own line, apart from "other"', async () => {
  const { deps, add, now } = await setup()
  const t0 = Math.floor(now / HOUR) * HOUR
  await add({ namespace: 'billing', time: t0 + 1000, cost_usd: 2 })
  await add({ namespace: null, time: t0 + 1000, cost_usd: 3 })
  const f = parseFilter({ from: String(t0 - HOUR), to: String(t0 + HOUR) }, now)
  const o = await overview(deps.db, f)
  expect(o.series).toEqual([
    { bucket: t0, namespace: 'billing', spend: 2, calls: 1 },
    { bucket: t0, namespace: '', spend: 3, calls: 1 },
  ])
  // Only calls with no namespace: there is no named line and no "other" line.
  const only = await overview(deps.db, { ...f, actor: 'nobody' })
  expect(only.series).toEqual([])
  await deps.db.deleteFrom('call_logs').where('namespace', '=', 'billing').execute()
  expect((await overview(deps.db, f)).series).toEqual([{ bucket: t0, namespace: '', spend: 3, calls: 1 }])
})
