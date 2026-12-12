import { describe, expect, test } from 'vitest'
import { evaluateUnusual, isUnusual } from '../src/alerts/unusual'
import { setSetting } from '../src/settings'
import { makeDeps, seed, withEmail } from './helpers'
import type { Deps } from '../src/pipeline'

const FROM = 'gateway@example.com'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const WEEK = 7 * DAY
// The fixed clock is 2023-11-14T22:13:20Z, so the hour checked is 21:00 to 22:00.
const T0 = 1_700_000_000_000
const CHECKED_END = Math.floor(T0 / HOUR) * HOUR
const CHECKED_START = CHECKED_END - HOUR
/** A time inside the checked hour, `weeks` weeks earlier. */
const inHour = (weeks: number) => CHECKED_START + 30 * 60_000 - weeks * WEEK

let n = 0
async function spend(deps: Deps, time: number, cost: number, over: Record<string, unknown> = {}) {
  await deps.db.insertInto('call_logs').values({
    id: `l${++n}`, time, latency_ms: 1, status: 'ok', request_id: null, namespace: 'billing.invoices', tier: null, purpose: null,
    actor_type: 'agent', actor_id: 'bot-a', owner_id: null, token_id: null, provider: 'openrouter', provider_key_label: null, model: 'm',
    attempts: '[]', attempt_count: 1, input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_usd: cost, cost_source: 'computed',
    error_code: null, metadata: null, ...over,
  } as never).execute()
}
/** One row per listed week, in the same hour of the week. */
const history = async (deps: Deps, costs: number[], over: Record<string, unknown> = {}) => {
  for (const [i, c] of costs.entries()) await spend(deps, inHour(i + 1), c, over)
}
const setup = async () => {
  const ctx = await makeDeps()
  await seed(ctx.deps)
  const mail = withEmail(ctx.deps)
  return { ...ctx, mail }
}
const events = (deps: Deps) => deps.db.selectFrom('alert_events').selectAll().orderBy('scope').execute()

describe('isUnusual', () => {
  test.each([
    ['flat history and a jump', 20, [1, 1, 1, 1], 3, 5, true],
    ['a jump under the floor', 4, [0.1, 0.1, 0.1, 0.1], 3, 5, false],
    ['equal to the limit is not unusual', 5, [1, 3, 1, 3], 3, 0, false], // mean 2, population sd 1, limit 5
    ['just over the limit is unusual', 5.01, [1, 3, 1, 3], 3, 0, true],
    ['history of zeros and a jump over the floor', 5.01, [0, 0, 0, 0], 3, 5, true],
    ['history of zeros and exactly the floor', 5, [0, 0, 0, 0], 3, 5, false],
    ['multiplier 0: above the mean and the floor', 6, [4, 4], 0, 5, true],
    ['multiplier 0: equal to the mean', 6, [6, 6], 0, 5, false],
    ['no history', 100, [], 3, 5, false],
  ] as const)('%s', (_name, current, hist, mult, floor, want) => {
    expect(isUnusual(current, [...hist], mult, floor)).toBe(want)
  })
})

describe('evaluateUnusual', () => {
  test('no alert with 6 days of history', async () => {
    const { deps, mail } = await setup()
    await spend(deps, T0 - 6 * DAY, 1, { namespace: 'old.ns', actor_id: 'old-bot' })
    await history(deps, [1], {})
    await spend(deps, inHour(0), 20)
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 0, emails: 0 })
    expect(mail.sent).toHaveLength(0)
  })

  test('4 weeks of flat history and a jump alert for the namespace and the actor, and email the admins', async () => {
    const { deps, mail } = await setup()
    await history(deps, [1, 1, 1, 1])
    await spend(deps, inHour(0), 20)
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 2, emails: 2 })
    expect(mail.sent.map((m) => m.subject).sort()).toEqual([
      '[AI Gateway] Unusual spend: actor bot-a',
      '[AI Gateway] Unusual spend: namespace billing.invoices',
    ])
    const m = mail.sent.find((x) => x.subject.endsWith('namespace billing.invoices'))!
    expect(m.from).toBe(FROM)
    expect(m.to).toEqual(['ada@example.com'])
    for (const part of ['2023-11-14T21:00:00.000Z', '$20.00', '$1.00', 'billing.invoices', 'bot-a']) expect(m.text).toContain(part)
    expect(m.text).toContain(`https://gw.example.com/admin/logs?from=${CHECKED_START}&to=${CHECKED_END}&namespace=billing.invoices`)
    const ev = await events(deps)
    expect(ev).toHaveLength(2)
    expect(ev[0]).toMatchObject({ kind: 'unusual', scope: 'actor bot-a', value: 20, threshold: 1, emailed: 1, email_error: null, rule_id: null })
    const state = await deps.db.selectFrom('alert_state').selectAll().where('state_key', '=', 'unusual|namespace|billing.invoices').executeTakeFirstOrThrow()
    expect(state.window_start).toBe(CHECKED_START)
  })

  test('the same hour checked twice sends once', async () => {
    const { deps, mail, advance } = await setup()
    await history(deps, [1, 1, 1, 1])
    await spend(deps, inHour(0), 20)
    await evaluateUnusual(deps, FROM)
    advance(10 * 60_000)
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 0, emails: 0 })
    expect(mail.sent).toHaveLength(2)
    expect(await events(deps)).toHaveLength(2)
  })

  test('two runs at the same time send once per key', async () => {
    const { deps, mail } = await setup()
    await history(deps, [1, 1, 1, 1])
    await spend(deps, inHour(0), 20)
    const [a, b] = await Promise.all([evaluateUnusual(deps, FROM), evaluateUnusual(deps, FROM)])
    expect(a.emails + b.emails).toBe(2)
    expect(mail.sent).toHaveLength(2)
  })

  test('the next hour alerts again', async () => {
    const { deps, mail, advance } = await setup()
    await history(deps, [1, 1, 1, 1])
    await spend(deps, inHour(0), 20)
    await evaluateUnusual(deps, FROM)
    // One hour later the hour checked is 22:00 to 23:00. Give it history and a jump.
    advance(HOUR)
    for (let w = 1; w <= 4; w++) await spend(deps, inHour(w) + HOUR, 1)
    await spend(deps, inHour(0) + HOUR, 20)
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 2, emails: 2 })
    expect(mail.sent).toHaveLength(4)
  })

  test('an agent actor also emails its owner', async () => {
    const { deps, mail } = await setup()
    await deps.db.insertInto('users').values({ id: 'u2', email: 'bob@example.com', name: 'Bob', role: 'member', created_at: T0 } as never).execute()
    await history(deps, [1, 1, 1, 1], { owner_id: 'u2' })
    await spend(deps, inHour(0), 20, { owner_id: 'u2' })
    await evaluateUnusual(deps, FROM)
    const actor = mail.sent.find((x) => x.subject.endsWith('actor bot-a'))!
    const ns = mail.sent.find((x) => x.subject.endsWith('namespace billing.invoices'))!
    expect([...actor.to].sort()).toEqual(['ada@example.com', 'bob@example.com'])
    expect(ns.to).toEqual(['ada@example.com'])
  })

  test('spend under the floor is skipped', async () => {
    const { deps, mail } = await setup()
    await history(deps, [0.1, 0.1, 0.1, 0.1])
    await spend(deps, inHour(0), 4)
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 0, emails: 0 })
    expect(mail.sent).toHaveLength(0)
  })

  test('only one week of history is skipped', async () => {
    const { deps, mail } = await setup()
    // The oldest row is 8 days old, so only the week-1 hour is covered.
    await spend(deps, T0 - 8 * DAY, 1, { namespace: 'old.ns', actor_id: 'old-bot' })
    await history(deps, [1])
    await spend(deps, inHour(0), 20)
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 0, emails: 0 })
    expect(mail.sent).toHaveLength(0)
  })

  test('a week with no rows counts as $0 once the history covers it', async () => {
    const { deps } = await setup()
    // Weeks 1 and 3 have spend; weeks 2 and 4 have none. History is [3, 0, 3, 0]: mean 1.5, sd 1.5, limit 6.
    await spend(deps, inHour(1), 3)
    await spend(deps, inHour(3), 3)
    await spend(deps, inHour(4) - HOUR, 0.01, { namespace: 'other', actor_id: 'other-bot' }) // makes week 4 covered
    await spend(deps, inHour(0), 6.5)
    expect(await evaluateUnusual(deps, FROM)).toMatchObject({ alerts: 2 })
  })

  test('a new agent with a steady $10 per hour for its first 24 hours sends no alert', async () => {
    const { deps, mail, advance } = await setup()
    // An old row for another key makes the whole log older than 4 weeks. The new agent has no history of its own.
    await spend(deps, T0 - 30 * DAY, 1, { namespace: 'old.ns', actor_id: 'old-bot' })
    const first = CHECKED_END
    for (let h = 0; h < 24; h++) await spend(deps, first + h * HOUR + 30 * 60_000, 10, { namespace: 'new.ns', actor_id: 'new-bot' })
    advance(HOUR + 1) // the hour checked is then 22:00 to 23:00
    for (let h = 1; h <= 24; h++) {
      await evaluateUnusual(deps, FROM)
      advance(HOUR)
    }
    expect(mail.sent).toHaveLength(0)
  })

  test('a disabled admin does not receive the unusual-usage email', async () => {
    const { deps, mail } = await setup()
    const disabledAt = deps.now()
    await deps.db.insertInto('users').values({ id: 'u2', email: 'disabled@example.com', name: 'Disabled', role: 'admin', created_at: T0, disabled_at: disabledAt } as never).execute()
    await history(deps, [1, 1, 1, 1])
    await spend(deps, inHour(0), 20)
    await evaluateUnusual(deps, FROM)
    const ns = mail.sent.find((x) => x.subject.endsWith('namespace billing.invoices'))!
    expect(ns.to).toEqual(['ada@example.com'])
  })

  test('setting enabled false does nothing', async () => {
    const { deps, mail } = await setup()
    await setSetting(deps.db, 'alerts.unusual', { enabled: false, multiplier: 3, floorUsd: 5 }, T0)
    await history(deps, [1, 1, 1, 1])
    await spend(deps, inHour(0), 20)
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 0, emails: 0 })
    expect(mail.sent).toHaveLength(0)
  })

  test('a changed multiplier and floor are used', async () => {
    const { deps, mail } = await setup()
    await history(deps, [1, 3, 1, 3]) // mean 2, sd 1
    await spend(deps, inHour(0), 6)
    await setSetting(deps.db, 'alerts.unusual', { enabled: true, multiplier: 5, floorUsd: 5 }, T0) // limit 7
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 0, emails: 0 })
    await setSetting(deps.db, 'alerts.unusual', { enabled: true, multiplier: 3, floorUsd: 6 }, T0) // 6 is not above the floor
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 0, emails: 0 })
    await setSetting(deps.db, 'alerts.unusual', { enabled: true, multiplier: 1, floorUsd: 2 }, T0) // limit 3
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 2, emails: 2 })
    expect(mail.sent[0]!.text).toContain('$3.00')
  })

  test('without an email sender the event is recorded with the reason', async () => {
    const { deps } = await setup()
    deps.email = null
    await history(deps, [1, 1, 1, 1])
    await spend(deps, inHour(0), 20)
    expect(await evaluateUnusual(deps, FROM)).toEqual({ alerts: 2, emails: 0 })
    const ev = await events(deps)
    expect(ev.every((e) => e.emailed === 0 && e.email_error === 'email is not set up')).toBe(true)
  })

  test('names with HTML are escaped in the email', async () => {
    const { deps, mail } = await setup()
    const bad = { namespace: 'x<b>y', actor_id: 'a"<i>' }
    await history(deps, [1, 1, 1, 1], bad)
    await spend(deps, inHour(0), 20, bad)
    await evaluateUnusual(deps, FROM)
    expect(mail.sent.length).toBeGreaterThan(0)
    for (const m of mail.sent) {
      expect(m.html).not.toContain('<b>')
      expect(m.html).not.toContain('<i>')
      expect(m.html).toContain('&lt;')
    }
  })
})
