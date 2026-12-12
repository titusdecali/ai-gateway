import { expect, test } from 'vitest'
import { ALERT_EMAIL_COOLDOWN_MS, evaluateRules, MAX_EMAILS_PER_RULE_PER_RUN } from '../src/alerts/evaluate'
import { alertEmail, money } from '../src/alerts/message'
import { createAlertRule, type NewAlertRule } from '../src/alerts/rules'
import { EmailError } from '../src/email/types'
import { windowStart } from '../src/spend'
import { makeDeps, seed, withEmail } from './helpers'
import type { Deps } from '../src/pipeline'

const FROM = 'gateway@example.com'
const T0 = 1_700_000_000_000 // 2023-11-14T22:13:20Z
const DAY = 86_400_000

test.each([
  [0, '$0.00'], [12.345, '$12.35'], [0.01, '$0.01'], [0.004, '$0.004'], [0.000024, '$0.000024'], [0.00012345, '$0.00012'], [50, '$50.00'],
])('money(%d) is %s', (n, text) => {
  expect(money(n)).toBe(text)
})
const rule = (over: Partial<NewAlertRule> = {}): NewAlertRule => ({
  name: 'Daily spend', kind: 'alert', scopeType: 'all', scopeValue: null, metric: 'spend', window: 'day',
  threshold: 10, recipients: ['boss@example.com'], notifyOwner: false, ...over,
})
let n = 0
async function spend(deps: Deps, cost: number, over: Record<string, unknown> = {}) {
  await deps.db.insertInto('call_logs').values({
    id: `l${++n}`, time: deps.now(), latency_ms: 1, status: 'ok', request_id: null, namespace: 'billing.invoices', tier: null, purpose: null,
    actor_type: 'agent', actor_id: 'bot-a', owner_id: null, token_id: null, provider: 'openrouter', provider_key_label: null, model: 'm',
    attempts: '[]', attempt_count: 1, input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_usd: cost, cost_source: 'computed',
    error_code: null, metadata: null, ...over,
  } as never).execute()
}
const events = (deps: Deps) => deps.db.selectFrom('alert_events').selectAll().orderBy('time').orderBy('id').execute()
const setup = async () => {
  const ctx = await makeDeps()
  await seed(ctx.deps)
  const mail = withEmail(ctx.deps)
  return { ...ctx, mail }
}

test('first breach sends one email with the rule, numbers, scope, tops, and link', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 8, { actor_id: 'bot-a', namespace: 'billing.invoices' })
  await spend(deps, 7, { actor_id: 'bot-b', namespace: 'support.chat' })
  const r = await evaluateRules(deps, FROM)
  expect(r).toEqual({ breaches: 1, recoveries: 0, emails: 1 })
  expect(mail.sent).toHaveLength(1)
  const m = mail.sent[0]!
  expect(m.from).toBe(FROM)
  expect(m.to).toEqual(['boss@example.com'])
  expect(m.subject).toBe('[AI Gateway] Daily spend: all usage passed $10.00 per day')
  for (const part of ['Daily spend', '$15.00', '$10.00', 'billing.invoices', 'support.chat', 'bot-a', 'bot-b']) expect(m.text).toContain(part)
  const ws = windowStart(deps.now(), 'day')
  expect(m.text).toContain(`https://gw.example.com/admin/logs?from=${ws}`)
  const [e] = await events(deps)
  expect(e).toMatchObject({ kind: 'breach', value: 15, threshold: 10, emailed: 1, email_error: null })
})

test('a second run 10 minutes later with higher spend sends nothing', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  advance(10 * 60_000)
  await spend(deps, 20)
  const r = await evaluateRules(deps, FROM)
  expect(r).toEqual({ breaches: 0, recoveries: 0, emails: 0 })
  expect(mail.sent).toHaveLength(1)
  expect(await events(deps)).toHaveLength(1)
})

test('a run 61 minutes later, still over in the same window, sends nothing', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  advance(ALERT_EMAIL_COOLDOWN_MS + 60_000)
  const r = await evaluateRules(deps, FROM)
  expect(r.emails).toBe(0)
  expect(mail.sent).toHaveLength(1)
})

test('a month rule breached and checked every 5 minutes for 3 days sends exactly one email', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule({ window: 'month' }), T0)
  await spend(deps, 15)
  for (let i = 0; i < 3 * 24 * 12; i++) { await evaluateRules(deps, FROM); advance(5 * 60_000) }
  expect(mail.sent).toHaveLength(1)
})

test('an hour rule over for 4 hours sends one breach email per hour and no Cleared', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule({ window: 'hour' }), T0)
  let lastWs = -1
  for (let i = 0; i < 48; i++) {
    const ws = windowStart(deps.now(), 'hour')
    if (ws !== lastWs) { await spend(deps, 15); lastWs = ws }
    await evaluateRules(deps, FROM)
    advance(5 * 60_000)
  }
  expect(mail.sent).toHaveLength(4)
  expect(mail.sent.some((m) => m.subject.includes('Cleared'))).toBe(false)
  expect((await events(deps)).map((e) => e.kind)).toEqual(['breach', 'breach', 'breach', 'breach'])
})

test('a day rule over on day 1 and quiet on day 2 sends one breach and one recovery', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  for (let i = 0; i < 26 * 12; i++) { await evaluateRules(deps, FROM); advance(5 * 60_000) }
  expect(mail.sent.map((m) => m.subject.includes('Cleared'))).toEqual([false, true])
})

test('a breach is held until one hour after the recovery email, then sent once', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  advance(96 * 60_000 + 40_000) // 23:50:00 UTC
  await spend(deps, 15)
  await evaluateRules(deps, FROM) // breach email
  advance(15 * 60_000) // 00:05, next day, quiet
  await evaluateRules(deps, FROM) // recovery email
  expect(mail.sent).toHaveLength(2)
  advance(15 * 60_000) // 00:20
  await spend(deps, 15)
  const sentAt: number[] = []
  while (deps.now() < windowStart(deps.now(), 'day') + 2 * 3_600_000) {
    const before = mail.sent.length
    await evaluateRules(deps, FROM)
    if (mail.sent.length > before) sentAt.push(deps.now())
    advance(5 * 60_000)
  }
  // The recovery went out at 00:05, so the next email may go at 01:05.
  expect(sentAt).toEqual([windowStart(deps.now(), 'day') + 65 * 60_000])
  expect(mail.sent).toHaveLength(3)
})

test('50 actors over a * rule in one run: 10 single emails, one summary of the other 40, 50 events; the next run sends nothing', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: '*' }), T0)
  for (let i = 0; i < 50; i++) await spend(deps, 12, { actor_id: `bot-${String(i).padStart(2, '0')}` })
  const r = await evaluateRules(deps, FROM)
  expect(r).toEqual({ breaches: 50, recoveries: 0, emails: 11 })
  expect(mail.sent).toHaveLength(11)
  expect(MAX_EMAILS_PER_RULE_PER_RUN).toBe(10)
  const summary = mail.sent.filter((m) => m.subject.endsWith('40 more passed the limit'))
  expect(summary).toHaveLength(1)
  expect(summary[0]!.subject).toBe('[AI Gateway] Daily spend: 40 more passed the limit')
  expect(summary[0]!.to).toEqual(['boss@example.com'])
  expect(summary[0]!.text).toContain('caller bot-49: $12.00')
  expect(summary[0]!.text).not.toContain('caller bot-00')
  const ev = await events(deps)
  expect(ev).toHaveLength(50)
  expect(ev.every((e) => e.emailed === 1)).toBe(true)
  advance(5 * 60_000)
  expect((await evaluateRules(deps, FROM)).emails).toBe(0)
  expect(mail.sent).toHaveLength(11)
})

test('the summary lists at most 50 values, then says how many more', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: '*' }), T0)
  for (let i = 0; i < 70; i++) await spend(deps, 12, { actor_id: `bot-${String(i).padStart(2, '0')}` })
  await evaluateRules(deps, FROM)
  const m = mail.sent.find((x) => x.subject.endsWith('60 more passed the limit'))!
  expect(m.text.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(50)
  expect(m.text).toContain('and 10 more')
})

test('over the per-run limit with no listed recipients: events say why and are not retried', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: '*', recipients: [], notifyOwner: true }), T0)
  for (let i = 0; i < 12; i++) {
    await deps.db.insertInto('users').values({ id: `o${i}`, email: `o${i}@example.com`, name: `O${i}`, role: 'member', created_at: T0 } as never).execute()
    await spend(deps, 12, { actor_id: `o${i}`, actor_type: 'human', owner_id: null })
  }
  expect((await evaluateRules(deps, FROM)).emails).toBe(10)
  expect(mail.sent).toHaveLength(10)
  const over = (await events(deps)).filter((e) => e.emailed === 0)
  expect(over).toHaveLength(2)
  expect(over.every((e) => e.email_error === 'over the per-run email limit')).toBe(true)
  advance(5 * 60_000)
  expect((await evaluateRules(deps, FROM)).emails).toBe(0)
  expect(await events(deps)).toHaveLength(12)
})

test('recovery emails use the same limit and summary', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: '*' }), T0)
  for (let i = 0; i < 15; i++) await spend(deps, 12, { actor_id: `bot-${String(i).padStart(2, '0')}` })
  await evaluateRules(deps, FROM)
  expect(mail.sent).toHaveLength(11)
  advance(DAY)
  const r = await evaluateRules(deps, FROM)
  expect(r.recoveries).toBe(15)
  expect(mail.sent).toHaveLength(11 + 10 + 1)
  expect(mail.sent[mail.sent.length - 1]!.subject).toBe('[AI Gateway] Cleared: Daily spend: 5 more cleared')
})

test('a cap rule breach email says new calls are blocked', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ kind: 'cap' }), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  expect(mail.sent[0]!.text).toContain('New calls through the gateway are blocked until this day ends (UTC), or until an admin raises the spending limit.')
  expect(mail.sent[0]!.html).toContain('New calls through the gateway are blocked until this day ends (UTC), or until an admin raises the spending limit.')
  expect(mail.sent[0]!.text).not.toContain('from all usage')
})

test('a cap breach email has no &to in dashboard link, a change-limit link, and new window text', async () => {
  const { deps, mail } = await setup()
  const id = await createAlertRule(deps.db, rule({ kind: 'cap' }), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  const m = mail.sent[0]!
  expect(m.text).not.toContain('&to=')
  expect(m.text).not.toContain('window')
  expect(m.text).not.toContain('scope')
  expect(m.text).toContain('Change this spending limit: https://gw.example.com/admin/alerts?rule=' + id)
  expect(m.text).toContain('Counted since ')
})

test('an alert rule breach email has no blocked sentence', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  expect(mail.sent[0]!.text).not.toContain('blocked')
})

test('value under the threshold makes no event', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 9.99)
  expect(await evaluateRules(deps, FROM)).toEqual({ breaches: 0, recoveries: 0, emails: 0 })
  expect(await events(deps)).toHaveLength(0)
  expect(mail.sent).toHaveLength(0)
})

test('breach, then next window with no spend: one recovery email and state cleared', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  advance(DAY)
  const r = await evaluateRules(deps, FROM)
  expect(r).toEqual({ breaches: 0, recoveries: 1, emails: 1 })
  expect(mail.sent[1]!.subject).toBe('[AI Gateway] Cleared: Daily spend (all usage)')
  // The row is deleted when it clears, so cleared '*' values do not pile up.
  expect(await deps.db.selectFrom('alert_state').selectAll().execute()).toEqual([])
  expect((await events(deps)).map((e) => e.kind)).toEqual(['breach', 'recovery'])
  // A later run does nothing more.
  advance(60_000)
  expect(await evaluateRules(deps, FROM)).toEqual({ breaches: 0, recoveries: 0, emails: 0 })
})

test('value under threshold inside the same window (e.g. rule threshold raised) sends a recovery', async () => {
  const { deps, mail } = await setup()
  const id = await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  await deps.db.updateTable('alert_rules').set({ threshold: 100 }).where('id', '=', id).execute()
  const r = await evaluateRules(deps, FROM)
  expect(r.recoveries).toBe(1)
  expect(mail.sent).toHaveLength(2)
})

test('next window still over: one new breach email, no recovery email or event', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  advance(DAY)
  await spend(deps, 12)
  const r = await evaluateRules(deps, FROM)
  expect(r).toEqual({ breaches: 1, recoveries: 0, emails: 1 })
  expect(mail.sent).toHaveLength(2)
  expect((await events(deps)).map((e) => e.kind)).toEqual(['breach', 'breach'])
  expect(mail.sent[1]!.subject).toBe('[AI Gateway] Daily spend: all usage passed $10.00 per day')
  expect(mail.sent[1]!.text).toContain('$12.00')
})

test('next window under the threshold: the recovery email describes the window that ended', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  advance(DAY)
  await spend(deps, 3)
  const r = await evaluateRules(deps, FROM)
  expect(r).toEqual({ breaches: 0, recoveries: 1, emails: 1 })
  const rec = mail.sent[1]!
  expect(rec.subject).toBe('[AI Gateway] Cleared: Daily spend (all usage)')
  expect(rec.text).toContain('$15.00')
  expect(rec.text).toContain('ended')
  expect(rec.text).not.toContain('$3.00')
  expect(rec.html).not.toContain('$3.00')
  expect(rec.text).toContain(`from=${windowStart(T0, 'day')}&to=${windowStart(T0, 'day') + DAY}`)
})

test('scope * by actor: two actors over, one under: one email each, and a later one for bot-c', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: '*', threshold: 10 }), T0)
  await spend(deps, 12, { actor_id: 'bot-a' })
  await spend(deps, 11, { actor_id: 'bot-b' })
  await spend(deps, 3, { actor_id: 'bot-c' })
  const r = await evaluateRules(deps, FROM)
  expect(r).toEqual({ breaches: 2, recoveries: 0, emails: 2 })
  expect((await events(deps)).map((e) => e.scope).sort()).toEqual(['actor bot-a', 'actor bot-b'])
  // bot-c passes the threshold 30 minutes later and gets its own email.
  advance(30 * 60_000)
  await spend(deps, 10, { actor_id: 'bot-c' })
  expect(await evaluateRules(deps, FROM)).toMatchObject({ breaches: 1, emails: 1 })
  advance(31 * 60_000) // 61 minutes after the first two emails: nothing repeats inside the window.
  expect((await evaluateRules(deps, FROM)).emails).toBe(0)
  expect(mail.sent).toHaveLength(3)
  expect(await deps.db.selectFrom('alert_state').select('state_key').execute()).toHaveLength(3)
})

test('scope * on namespace checks each full name on its own, not by prefix', async () => {
  const { deps } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'namespace', scopeValue: '*', threshold: 10 }), T0)
  await spend(deps, 6, { namespace: 'billing' })
  await spend(deps, 6, { namespace: 'billing.invoices' })
  expect((await evaluateRules(deps, FROM)).breaches).toBe(0)
  await spend(deps, 5, { namespace: 'billing.invoices' })
  expect((await evaluateRules(deps, FROM)).breaches).toBe(1)
})

test('a namespace rule with a value covers the prefix', async () => {
  const { deps } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'namespace', scopeValue: 'billing', threshold: 10 }), T0)
  await spend(deps, 6, { namespace: 'billing' })
  await spend(deps, 6, { namespace: 'billing.invoices' })
  expect((await evaluateRules(deps, FROM)).breaches).toBe(1)
})

test('a scope that cleared (no rows now, still in state) is seen as a recovery', async () => {
  const { deps, advance } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: '*' }), T0)
  await spend(deps, 15, { actor_id: 'bot-a' })
  await evaluateRules(deps, FROM)
  advance(DAY)
  expect((await evaluateRules(deps, FROM)).recoveries).toBe(1)
})

test('a disabled owner does not receive an email for an owner-scope rule with notifyOwner true', async () => {
  const { deps, mail } = await setup()
  await deps.db.updateTable('users').set({ disabled_at: T0 }).where('id', '=', 'u1').execute()
  await createAlertRule(deps.db, rule({ scopeType: 'owner', scopeValue: 'u1', recipients: [], notifyOwner: true }), T0)
  await spend(deps, 15, { actor_type: 'agent', actor_id: 'bot-a', owner_id: 'u1' })
  expect((await evaluateRules(deps, FROM)).emails).toBe(0)
  expect(mail.sent).toHaveLength(0)
})

test('notify_owner adds the agent owner email once, without duplicates', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: '*', recipients: ['ADA@example.com', 'boss@example.com'], notifyOwner: true }), T0)
  await spend(deps, 15, { actor_id: 'bot-a', owner_id: 'u1' })
  await evaluateRules(deps, FROM)
  expect(mail.sent).toHaveLength(1)
  expect(mail.sent[0]!.to.slice().sort()).toEqual(['ADA@example.com', 'boss@example.com'])
})

test('notify_owner: scope owner uses that user, and a human actor is its own owner', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'owner', scopeValue: 'u1', recipients: [], notifyOwner: true, name: 'o' }), T0)
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: 'u1', recipients: [], notifyOwner: true, name: 'h' }), T0)
  await spend(deps, 15, { actor_type: 'human', actor_id: 'u1', owner_id: null })
  await spend(deps, 15, { actor_type: 'agent', actor_id: 'x', owner_id: 'u1' })
  await evaluateRules(deps, FROM)
  expect(mail.sent.map((m) => m.to)).toEqual([['ada@example.com'], ['ada@example.com']])
})

test('no sender, no from address, or no recipients: event with a reason and no email', async () => {
  const a = await setup()
  a.deps.email = null
  await createAlertRule(a.deps.db, rule(), T0)
  await spend(a.deps, 15)
  await evaluateRules(a.deps, FROM)
  expect((await events(a.deps))[0]).toMatchObject({ emailed: 0, email_error: 'email is not set up' })

  const b = await setup()
  await createAlertRule(b.deps.db, rule(), T0)
  await spend(b.deps, 15)
  await evaluateRules(b.deps, null)
  expect((await events(b.deps))[0]).toMatchObject({ emailed: 0, email_error: 'email is not set up' })
  expect(b.mail.sent).toHaveLength(0)

  const c = await setup()
  await createAlertRule(c.deps.db, rule({ scopeType: 'actor', scopeValue: 'bot-a', recipients: [], notifyOwner: true }), T0)
  await spend(c.deps, 15)
  await evaluateRules(c.deps, FROM)
  expect((await events(c.deps))[0]).toMatchObject({ emailed: 0, email_error: 'no recipients' })
})

test('a sender that throws: event with the error, and the next run sends', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  mail.failWith(new EmailError('503'))
  const r1 = await evaluateRules(deps, FROM)
  expect(r1).toEqual({ breaches: 1, recoveries: 0, emails: 0 })
  expect((await events(deps))[0]).toMatchObject({ emailed: 0, email_error: '503' })
  mail.failWith(null)
  expect((await evaluateRules(deps, FROM)).emails).toBe(1)
  expect(mail.sent).toHaveLength(1)
  mail.failWith(new Error('secret-token-xyz'))
  // Not due again, so force a failing run on a fresh rule.
  await createAlertRule(deps.db, rule({ name: 'second' }), T0)
  await evaluateRules(deps, FROM)
  const errs = (await events(deps)).map((e) => e.email_error)
  expect(errs).toContain('send failed')
  expect(JSON.stringify(errs)).not.toContain('secret')
})

test('a disabled rule does nothing', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, { ...rule(), enabled: false }, T0)
  await spend(deps, 15)
  expect(await evaluateRules(deps, FROM)).toEqual({ breaches: 0, recoveries: 0, emails: 0 })
  expect(mail.sent).toHaveLength(0)
})

test('a cap rule also alerts', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ kind: 'cap' }), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  expect(mail.sent).toHaveLength(1)
})

test('two overlapping runs send one email for the same breach', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  const [a, b] = await Promise.all([evaluateRules(deps, FROM), evaluateRules(deps, FROM)])
  expect(a.emails + b.emails).toBe(1)
  expect(mail.sent).toHaveLength(1)
  expect(await events(deps)).toHaveLength(1)
})

test('HTML escapes a rule name', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ name: '<script>alert(1)</script> & co' }), T0)
  await spend(deps, 15, { namespace: 'a-b', actor_id: '<img src=x>' })
  await evaluateRules(deps, FROM)
  const m = mail.sent[0]!
  expect(m.html).not.toContain('<script>')
  expect(m.html).not.toContain('<img')
  expect(m.html).toContain('&lt;script&gt;')
  expect(m.html).toContain('&amp; co')
  expect(m.text).toContain('<script>') // plain text is not escaped
})

test('the link holds the scope and the window', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'actor', scopeValue: 'bot a' }), T0)
  await spend(deps, 15, { actor_id: 'bot a' })
  await evaluateRules(deps, FROM)
  const ws = windowStart(deps.now(), 'day')
  expect(mail.sent[0]!.text).toContain(`/admin/logs?from=${ws}&actor=bot%20a`)
})

test('no link when publicUrl is null; a trailing slash is not doubled', () => {
  const facts = {
    kind: 'breach' as const, ruleName: 'r', metric: 'spend' as const, window: 'day' as const, value: 1, threshold: 1,
    scopeType: 'actor' as const, scopeValue: 'x', windowStart: 0, now: 5, topNamespaces: [], topActors: [],
  }
  expect(alertEmail(facts, null).text).not.toContain('/admin/logs')
  expect(alertEmail(facts, 'https://gw.example.com/').text).toContain('https://gw.example.com/admin/logs?from=0&actor=x')
})

test('calls metric text has no dollar sign', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ metric: 'calls', threshold: 2, name: 'Call volume' }), T0)
  await spend(deps, 0)
  await spend(deps, 0)
  await evaluateRules(deps, FROM)
  const m = mail.sent[0]!
  expect(m.subject).toBe('[AI Gateway] Call volume: all usage passed 2 calls per day')
  expect(m.subject + m.text + m.html).not.toContain('$')
})

test('email text holds no key or token', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  await evaluateRules(deps, FROM)
  const all = JSON.stringify(mail.sent)
  expect(all).not.toMatch(/sk-or|gw_|Bearer/)
})

test('owner scope counts the human own calls (owner_id null, actor_id = user id)', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'owner', scopeValue: 'u1', threshold: 10 }), T0)
  await spend(deps, 12, { actor_type: 'human', actor_id: 'u1', owner_id: null })
  expect((await evaluateRules(deps, FROM)).breaches).toBe(1)
  expect(mail.sent[0]!.text).toContain('u1: $12.00') // the top actors list uses the same rows
})

test('owner scope * merges agent spend under the owner with the human own spend', async () => {
  const { deps } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'owner', scopeValue: '*', threshold: 10 }), T0)
  await spend(deps, 6, { actor_type: 'human', actor_id: 'u1', owner_id: null })
  await spend(deps, 6, { actor_type: 'agent', actor_id: 'bot-a', owner_id: 'u1' })
  await spend(deps, 4, { actor_type: 'agent', actor_id: 'bot-z', owner_id: 'u2' })
  expect((await evaluateRules(deps, FROM)).breaches).toBe(1)
  expect(await events(deps)).toMatchObject([{ scope: 'owner u1', value: 12 }])
})

test('a failed send is retried on the next run even when the clock moves on every read', async () => {
  const { deps, mail } = await setup()
  let t = T0
  deps.now = () => t++
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  mail.failWith(new EmailError('503'))
  expect((await evaluateRules(deps, FROM)).emails).toBe(0)
  t += 5 * 60_000
  mail.failWith(null)
  expect((await evaluateRules(deps, FROM)).emails).toBe(1)
  expect(mail.sent).toHaveLength(1)
})

test('namespace * lists tops for the exact name only', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ scopeType: 'namespace', scopeValue: '*', threshold: 10 }), T0)
  await spend(deps, 12, { namespace: 'billing', actor_id: 'bot-a' })
  await spend(deps, 20, { namespace: 'billing.invoices', actor_id: 'bot-b' })
  await evaluateRules(deps, FROM)
  const m = mail.sent.find((x) => x.subject.includes('app billing passed'))!
  expect(m.text).toContain('- billing: $12.00')
  expect(m.text).not.toContain('billing.invoices')
  expect(m.text).toContain('bot-a')
  expect(m.text).not.toContain('bot-b')
})

test('a calls rule lists the busiest, not the biggest spenders', async () => {
  const { deps, mail } = await setup()
  await createAlertRule(deps.db, rule({ metric: 'calls', threshold: 4 }), T0)
  await spend(deps, 100, { actor_id: 'rich' })
  for (let i = 0; i < 4; i++) await spend(deps, 0, { actor_id: 'busy' })
  await evaluateRules(deps, FROM)
  const t = mail.sent[0]!.text
  expect(t.indexOf('busy: 4 calls')).toBeGreaterThan(-1)
  expect(t.indexOf('busy')).toBeLessThan(t.indexOf('rich'))
})

test('a sender that keeps failing leaves one breach event, updated on each run', async () => {
  const { deps, mail, advance } = await setup()
  await createAlertRule(deps.db, rule(), T0)
  await spend(deps, 15)
  mail.failWith(new EmailError('HTTP 503'))
  for (let i = 0; i < 3; i++) { await evaluateRules(deps, FROM); advance(5 * 60_000) }
  const failing = await events(deps)
  expect(failing).toHaveLength(1)
  expect(failing[0]).toMatchObject({ kind: 'breach', emailed: 0, email_error: 'HTTP 503' })
  // When the sender works again, the same event is marked as sent.
  mail.failWith(null)
  expect((await evaluateRules(deps, FROM)).emails).toBe(1)
  const after = await events(deps)
  expect(after).toHaveLength(1)
  expect(after[0]).toMatchObject({ kind: 'breach', emailed: 1, email_error: null })
})
