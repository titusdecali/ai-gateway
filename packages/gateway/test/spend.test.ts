import { describe, expect, test } from 'vitest'
import { measure, measureEach, nextWindowStart, tokenSpend, topBy, windowStart } from '../src/spend'
import { getSetting } from '../src/settings'
import { newLogDraft, writeLog } from '../src/logs'
import type { CallStatus, Db } from '../src/db/types'
import { makeTestDb } from './helpers'

const NOW = Date.parse('2026-03-15T13:47:10Z')

interface RowOver {
  time?: number; status?: CallStatus; namespace?: string | null; actor_id?: string | null
  owner_id?: string | null; token_id?: string | null; provider?: string | null
  model?: string | null; cost_usd?: number
}

async function addRow(db: Db, over: RowOver = {}) {
  const draft = { ...newLogDraft(over.time ?? 1000), status: 'ok' as CallStatus }
  Object.assign(draft, over)
  await writeLog(db, draft, draft.time)
}

describe('window starts', () => {
  test('current window start for a fixed time', () => {
    expect(windowStart(NOW, 'hour')).toBe(Date.parse('2026-03-15T13:00:00Z'))
    expect(windowStart(NOW, 'day')).toBe(Date.parse('2026-03-15T00:00:00Z'))
    expect(windowStart(NOW, 'month')).toBe(Date.parse('2026-03-01T00:00:00Z'))
  })

  test('next window start for a fixed time', () => {
    expect(nextWindowStart(NOW, 'hour')).toBe(Date.parse('2026-03-15T14:00:00Z'))
    expect(nextWindowStart(NOW, 'day')).toBe(Date.parse('2026-03-16T00:00:00Z'))
    expect(nextWindowStart(NOW, 'month')).toBe(Date.parse('2026-04-01T00:00:00Z'))
  })

  test('December rolls into the next year', () => {
    const dec = Date.parse('2026-12-20T10:00:00Z')
    expect(nextWindowStart(dec, 'month')).toBe(Date.parse('2027-01-01T00:00:00Z'))
  })

  test('a time exactly on a window start stays in that window', () => {
    const t = Date.parse('2026-03-15T13:00:00Z')
    expect(windowStart(t, 'hour')).toBe(t)
    expect(nextWindowStart(t, 'hour')).toBe(t + 3_600_000)
  })
})

describe('measure', () => {
  test('spend sums cost_usd for each scope type', async () => {
    const db = await makeTestDb()
    await addRow(db, { namespace: 'billing', actor_id: 'a1', owner_id: 'o1', provider: 'openai', model: 'openai/m1', cost_usd: 1.5 })
    await addRow(db, { namespace: 'search', actor_id: 'a2', owner_id: 'o1', provider: 'anthropic', model: 'anthropic/m2', cost_usd: 2.25 })
    const spend = (type: any, value: string | null) => measure(db, { type, value }, 'spend', 0, 10_000)
    expect(await spend('all', null)).toBe(3.75)
    expect(await spend('namespace', 'billing')).toBe(1.5)
    expect(await spend('actor', 'a2')).toBe(2.25)
    expect(await spend('owner', 'o1')).toBe(3.75)
    expect(await spend('provider', 'openai')).toBe(1.5)
    expect(await spend('model', 'anthropic/m2')).toBe(2.25)
  })

  test('calls counts rows for each scope type', async () => {
    const db = await makeTestDb()
    await addRow(db, { namespace: 'billing', actor_id: 'a1', owner_id: 'o1', provider: 'openai', model: 'm1' })
    await addRow(db, { namespace: 'billing', actor_id: 'a1', owner_id: 'o1', provider: 'openai', model: 'm1' })
    await addRow(db, { namespace: 'search', actor_id: 'a2', owner_id: 'o2', provider: 'anthropic', model: 'm2' })
    const calls = (type: any, value: string | null) => measure(db, { type, value }, 'calls', 0, 10_000)
    expect(await calls('all', null)).toBe(3)
    expect(await calls('namespace', 'billing')).toBe(2)
    expect(await calls('actor', 'a2')).toBe(1)
    expect(await calls('owner', 'o1')).toBe(2)
    expect(await calls('provider', 'openai')).toBe(2)
    expect(await calls('model', 'm2')).toBe(1)
  })

  test('range includes from and excludes to', async () => {
    const db = await makeTestDb()
    await addRow(db, { time: 99, cost_usd: 1 })
    await addRow(db, { time: 100, cost_usd: 2 })
    await addRow(db, { time: 150, cost_usd: 4 })
    await addRow(db, { time: 200, cost_usd: 8 })
    expect(await measure(db, { type: 'all', value: null }, 'spend', 100, 200)).toBe(6)
    expect(await measure(db, { type: 'all', value: null }, 'calls', 100, 200)).toBe(2)
  })

  test('namespace scope covers the name and its children, not a name that only starts the same', async () => {
    const db = await makeTestDb()
    await addRow(db, { namespace: 'billing', cost_usd: 1 })
    await addRow(db, { namespace: 'billing.a.b', cost_usd: 2 })
    await addRow(db, { namespace: 'billing2', cost_usd: 4 })
    expect(await measure(db, { type: 'namespace', value: 'billing' }, 'spend', 0, 10_000)).toBe(3)
  })

  test('namespace scope treats LIKE characters in the value as plain text', async () => {
    const db = await makeTestDb()
    await addRow(db, { namespace: 'a_b', cost_usd: 1 })
    await addRow(db, { namespace: 'axb', cost_usd: 2 })
    await addRow(db, { namespace: 'a_b.child', cost_usd: 4 })
    expect(await measure(db, { type: 'namespace', value: 'a_b' }, 'spend', 0, 10_000)).toBe(5)
  })

  test('calls ignores rejected rows, and spend counts every status', async () => {
    const db = await makeTestDb()
    await addRow(db, { status: 'ok', cost_usd: 1 })
    await addRow(db, { status: 'failed', cost_usd: 2 })
    await addRow(db, { status: 'aborted', cost_usd: 4 })
    await addRow(db, { status: 'rejected', cost_usd: 0 })
    expect(await measure(db, { type: 'all', value: null }, 'calls', 0, 10_000)).toBe(3)
    expect(await measure(db, { type: 'all', value: null }, 'spend', 0, 10_000)).toBe(7)
  })

  test('an empty result is the number 0', async () => {
    const db = await makeTestDb()
    const s = await measure(db, { type: 'all', value: null }, 'spend', 0, 10_000)
    const c = await measure(db, { type: 'actor', value: 'nobody' }, 'calls', 0, 10_000)
    expect(s).toBe(0)
    expect(typeof s).toBe('number')
    expect(c).toBe(0)
    expect(typeof c).toBe('number')
  })
})

describe('measureEach', () => {
  test('groups by actor and leaves out null keys', async () => {
    const db = await makeTestDb()
    await addRow(db, { actor_id: 'a1', cost_usd: 1 })
    await addRow(db, { actor_id: 'a1', cost_usd: 2 })
    await addRow(db, { actor_id: 'a2', cost_usd: 4 })
    await addRow(db, { actor_id: null, cost_usd: 8 })
    const spend = await measureEach(db, 'actor', 'spend', 0, 10_000)
    expect(spend).toEqual(new Map([['a1', 3], ['a2', 4]]))
    const calls = await measureEach(db, 'actor', 'calls', 0, 10_000)
    expect(calls).toEqual(new Map([['a1', 2], ['a2', 1]]))
  })

  test('groups by the full namespace name', async () => {
    const db = await makeTestDb()
    await addRow(db, { namespace: 'billing', cost_usd: 1 })
    await addRow(db, { namespace: 'billing.a', cost_usd: 2 })
    await addRow(db, { namespace: 'billing.a', cost_usd: 4 })
    expect(await measureEach(db, 'namespace', 'spend', 0, 10_000))
      .toEqual(new Map([['billing', 1], ['billing.a', 6]]))
  })

  test('respects the time range and the calls rule', async () => {
    const db = await makeTestDb()
    await addRow(db, { time: 50, actor_id: 'a1', cost_usd: 1 })
    await addRow(db, { time: 100, actor_id: 'a1', cost_usd: 2 })
    await addRow(db, { time: 100, actor_id: 'a2', status: 'rejected' })
    expect(await measureEach(db, 'actor', 'spend', 100, 200)).toEqual(new Map([['a1', 2], ['a2', 0]]))
    expect(await measureEach(db, 'actor', 'calls', 100, 200)).toEqual(new Map([['a1', 1]]))
  })
})

describe('topBy', () => {
  test('orders by spend then key, and applies the limit', async () => {
    const db = await makeTestDb()
    await addRow(db, { namespace: 'b', cost_usd: 5 })
    await addRow(db, { namespace: 'a', cost_usd: 5 })
    await addRow(db, { namespace: 'a', cost_usd: 0 })
    await addRow(db, { namespace: 'c', cost_usd: 9 })
    await addRow(db, { namespace: 'd', cost_usd: 1 })
    await addRow(db, { namespace: 'd', status: 'rejected' })
    const all = await topBy(db, { type: 'all', value: null }, 'namespace', 0, 10_000, 10)
    expect(all).toEqual([
      { key: 'c', spend: 9, calls: 1 },
      { key: 'a', spend: 5, calls: 2 },
      { key: 'b', spend: 5, calls: 1 },
      { key: 'd', spend: 1, calls: 1 },
    ])
    const two = await topBy(db, { type: 'all', value: null }, 'namespace', 0, 10_000, 2)
    expect(two.map((r) => r.key)).toEqual(['c', 'a'])
  })

  test('applies the scope and groups by actor', async () => {
    const db = await makeTestDb()
    await addRow(db, { namespace: 'billing', actor_id: 'a1', cost_usd: 1 })
    await addRow(db, { namespace: 'billing.x', actor_id: 'a2', cost_usd: 2 })
    await addRow(db, { namespace: 'search', actor_id: 'a3', cost_usd: 8 })
    await addRow(db, { namespace: 'billing', actor_id: null, cost_usd: 16 })
    const rows = await topBy(db, { type: 'namespace', value: 'billing' }, 'actor_id', 0, 10_000, 5)
    expect(rows).toEqual([{ key: 'a2', spend: 2, calls: 1 }, { key: 'a1', spend: 1, calls: 1 }])
  })
})

describe('tokenSpend', () => {
  test('sums one token from the given time on', async () => {
    const db = await makeTestDb()
    await addRow(db, { time: 50, token_id: 't1', cost_usd: 1 })
    await addRow(db, { time: 100, token_id: 't1', cost_usd: 2 })
    await addRow(db, { time: 900, token_id: 't1', cost_usd: 4 })
    await addRow(db, { time: 900, token_id: 't2', cost_usd: 8 })
    expect(await tokenSpend(db, 't1', 100)).toBe(6)
    expect(await tokenSpend(db, 'none', 0)).toBe(0)
  })
})

describe('migration 0003_alerts', () => {
  test('creates the four tables', async () => {
    const db = await makeTestDb()
    await db.insertInto('alert_rules').values({
      id: 'r1', name: 'n', kind: 'alert', scope_type: 'all', scope_value: null, metric: 'spend',
      time_window: 'day', threshold: 5, recipients: '[]', notify_owner: 0, enabled: 1, created_at: 1,
    }).execute()
    await db.insertInto('alert_state').values({
      state_key: 'r1|*', breached: 0, window_start: 0, last_email_at: null, last_value: 0,
    }).execute()
    await db.insertInto('alert_events').values({
      id: 'e1', time: 1, state_key: 'r1|*', rule_id: 'r1', kind: 'breach', scope: 'all',
      value: 6, threshold: 5, emailed: 0, email_error: null,
    }).execute()
    await db.insertInto('job_runs').values({ name: 'alerts', last_run: 0, locked_until: 0 }).execute()
    for (const t of ['alert_rules', 'alert_state', 'alert_events', 'job_runs'] as const) {
      expect((await db.selectFrom(t).selectAll().execute()).length).toBe(1)
    }
  })
})

describe('new settings', () => {
  test('return their defaults', async () => {
    const db = await makeTestDb()
    expect(await getSetting(db, 'alerts.unusual')).toEqual({ enabled: true, multiplier: 3, floorUsd: 5 })
    expect(await getSetting(db, 'logs.retention_days')).toBe(400)
  })
})
