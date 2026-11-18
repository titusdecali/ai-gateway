import type { AlertRuleRow, AlertStateRow, Db } from '../db/types'
import { EmailError } from '../email/types'
import type { Deps } from '../pipeline'
import { measure, measureEach, nextWindowStart, topBy, windowStart, type Scope } from '../spend'
import { alertEmail, scopeText, type AlertFacts } from './message'

/** At most one email per rule and scope value per hour while a breach lasts. Brief section 10. */
export const ALERT_EMAIL_COOLDOWN_MS = 60 * 60 * 1000
// The email names the biggest namespaces and actors behind the number. Five fit in a phone screen.
const TOP_COUNT = 5

type AlertDeps = Pick<Deps, 'db' | 'now' | 'email' | 'publicUrl'>
interface Result { breaches: number; recoveries: number; emails: number }

/**
 * Checks every enabled rule once. Safe to run twice at the same time: each change of state is a conditional
 * write, and only the run that wins the write sends the email.
 */
export async function evaluateRules(deps: AlertDeps, from: string | null): Promise<Result> {
  const result: Result = { breaches: 0, recoveries: 0, emails: 0 }
  const rules = await deps.db.selectFrom('alert_rules').selectAll().where('enabled', '=', 1).orderBy('created_at').orderBy('id').execute()
  for (const rule of rules) await evaluateRule(deps, from, rule, result)
  return result
}

const stateKey = (rule: AlertRuleRow, scopeValue: string | null) => `${rule.id}|${scopeValue ?? 'all'}`

async function evaluateRule(deps: AlertDeps, from: string | null, rule: AlertRuleRow, result: Result): Promise<void> {
  const { db } = deps
  const now = deps.now()
  const ws = windowStart(now, rule.time_window)
  const end = nextWindowStart(now, rule.time_window)
  const prefix = `${rule.id}|`
  const stateRows = await db.selectFrom('alert_state').selectAll()
    .where((eb) => eb(eb.fn('substr', ['state_key', eb.val(1), eb.val(prefix.length)]), '=', prefix)).execute()
  const states = new Map(stateRows.map((s) => [s.state_key, s]))

  // Each entry is a concrete scope value and its number for this window.
  const checks: { scopeValue: string | null; value: number }[] = []
  if (rule.scope_type === 'all') {
    checks.push({ scopeValue: null, value: await measure(db, { type: 'all', value: null }, rule.metric, ws, end) })
  } else if (rule.scope_value !== '*') {
    checks.push({ scopeValue: rule.scope_value, value: await measure(db, { type: rule.scope_type, value: rule.scope_value }, rule.metric, ws, end) })
  } else {
    // '*' means each value on its own. The namespace is the exact name here, not a prefix.
    const each = await measureEach(db, rule.scope_type, rule.metric, ws, end)
    const seen = new Set<string>()
    for (const [value, n] of each) {
      // A value under the threshold with no state needs nothing.
      if (n >= rule.threshold || states.has(stateKey(rule, value))) { checks.push({ scopeValue: value, value: n }); seen.add(value) }
    }
    // A value with state but no rows in this window has cleared.
    for (const s of stateRows) {
      const value = s.state_key.slice(prefix.length)
      if (!seen.has(value)) checks.push({ scopeValue: value, value: 0 })
    }
  }
  for (const c of checks) await checkOne(deps, from, rule, c.scopeValue, c.value, states.get(stateKey(rule, c.scopeValue)), ws, result)
}

export type NewState = Omit<AlertStateRow, 'state_key'>

/** Writes the new state only if the row still holds the values this run read. Returns true when this run won. */
export async function claim(db: Db, key: string, old: AlertStateRow | undefined, next: NewState): Promise<boolean> {
  if (!old) {
    const r = await db.insertInto('alert_state').values({ state_key: key, ...next })
      .onConflict((oc) => oc.column('state_key').doNothing()).executeTakeFirst()
    return Number(r.numInsertedOrUpdatedRows ?? 0) > 0
  }
  let q = db.updateTable('alert_state').set(next)
    .where('state_key', '=', key).where('breached', '=', old.breached).where('window_start', '=', old.window_start)
  q = old.last_email_at === null ? q.where('last_email_at', 'is', null) : q.where('last_email_at', '=', old.last_email_at)
  const r = await q.executeTakeFirst()
  return Number(r.numUpdatedRows ?? 0) > 0
}

async function checkOne(
  deps: AlertDeps, from: string | null, rule: AlertRuleRow, scopeValue: string | null, value: number,
  old: AlertStateRow | undefined, ws: number, result: Result,
): Promise<void> {
  const { db } = deps
  const now = deps.now()
  const key = stateKey(rule, scopeValue)
  const over = value >= rule.threshold
  const ctx: Ctx = { deps, from, rule, scopeValue, value, key, ws }
  let state = old

  if (state && state.breached === 1) {
    const windowChanged = state.window_start !== ws
    if (!windowChanged && over) {
      const due = state.last_email_at === null || now - state.last_email_at >= ALERT_EMAIL_COOLDOWN_MS
      if (!due) { await db.updateTable('alert_state').set({ last_value: value }).where('state_key', '=', key).execute(); return }
      // Nobody to tell and no way to tell them: stay quiet and look again next run.
      if ((await sendPlan(ctx)).unavailable) return
      const next: NewState = { breached: 1, window_start: ws, last_email_at: now, last_value: value }
      if (!(await claim(db, key, state, next))) return
      if (await notify(ctx, 'breach', state.last_email_at)) result.emails++
      return
    }
    // The value dropped, or a new window began. Clear the state, tell people, and fall through if still over.
    const cleared: NewState = { breached: 0, window_start: ws, last_email_at: state.last_email_at, last_value: value }
    if (!(await claim(db, key, state, cleared))) return
    result.recoveries++
    if (await notify(ctx, 'recovery', null)) result.emails++
    state = { state_key: key, ...cleared }
    if (!over) return
  }

  if (!over) return
  const next: NewState = { breached: 1, window_start: ws, last_email_at: now, last_value: value }
  if (!(await claim(db, key, state, next))) return
  result.breaches++
  if (await notify(ctx, 'breach', null)) result.emails++
}

interface Ctx {
  deps: AlertDeps; from: string | null; rule: AlertRuleRow; scopeValue: string | null; value: number; key: string; ws: number
}

/** Who gets the email, or why nobody can. */
async function sendPlan(c: Ctx): Promise<{ to: string[]; unavailable: 'no recipients' | 'email is not set up' | null }> {
  const to = await recipientsOf(c.deps.db, c.rule, c.scopeValue)
  if (to.length === 0) return { to, unavailable: 'no recipients' }
  if (!c.deps.email || !c.from) return { to, unavailable: 'email is not set up' }
  return { to, unavailable: null }
}

async function recipientsOf(db: Db, rule: AlertRuleRow, scopeValue: string | null): Promise<string[]> {
  let listed: string[] = []
  try { listed = (JSON.parse(rule.recipients) as unknown[]).filter((a): a is string => typeof a === 'string') } catch { /* stored text is always JSON; treat damage as empty */ }
  const ids: string[] = []
  if (rule.notify_owner === 1 && scopeValue !== null) {
    if (rule.scope_type === 'owner') ids.push(scopeValue)
    if (rule.scope_type === 'actor') {
      const row = await db.selectFrom('call_logs').select('owner_id').where('actor_id', '=', scopeValue).orderBy('time', 'desc').limit(1).executeTakeFirst()
      ids.push(row?.owner_id ?? scopeValue)
    }
  }
  const owners = ids.length === 0 ? [] : await db.selectFrom('users').select('email').where('id', 'in', ids).execute()
  const out: string[] = []
  const seen = new Set<string>()
  for (const a of [...listed, ...owners.map((o) => o.email)]) {
    const k = a.toLowerCase()
    if (!seen.has(k)) { seen.add(k); out.push(a) }
  }
  return out
}

/**
 * Builds and sends the email, then records the event. The state was already claimed by this run.
 * When the email does not go out for a breach, last_email_at goes back to `restore` so the next run tries again.
 */
async function notify(c: Ctx, kind: 'breach' | 'recovery', restore: number | null): Promise<boolean> {
  const { deps, rule } = c
  const { db } = deps
  const now = deps.now()
  const end = nextWindowStart(now, rule.time_window)
  const plan = await sendPlan(c)
  let emailed = false
  let error: string | null = plan.unavailable
  if (!plan.unavailable && deps.email && c.from) {
    const scope: Scope = rule.scope_type === 'all' ? { type: 'all', value: null } : { type: rule.scope_type, value: c.scopeValue }
    const facts: AlertFacts = {
      kind, ruleName: rule.name, metric: rule.metric, window: rule.time_window, value: c.value, threshold: rule.threshold,
      scopeType: rule.scope_type, scopeValue: c.scopeValue, windowStart: c.ws, now,
      topNamespaces: await topBy(db, scope, 'namespace', c.ws, end, TOP_COUNT),
      topActors: await topBy(db, scope, 'actor_id', c.ws, end, TOP_COUNT),
    }
    const msg = alertEmail(facts, deps.publicUrl)
    try {
      await deps.email.send({ from: c.from, to: plan.to, ...msg })
      emailed = true
    } catch (e) {
      // Only the EmailError text is stored. Other errors may carry a URL or credential.
      error = e instanceof EmailError ? e.message : 'send failed'
    }
  }
  await db.insertInto('alert_events').values({
    id: crypto.randomUUID(), time: now, state_key: c.key, rule_id: rule.id, kind, scope: scopeText(rule.scope_type, c.scopeValue),
    value: c.value, threshold: rule.threshold, emailed: emailed ? 1 : 0, email_error: emailed ? null : error,
  }).execute()
  if (!emailed && kind === 'breach') {
    await db.updateTable('alert_state').set({ last_email_at: restore }).where('state_key', '=', c.key).where('last_email_at', '=', now).execute()
  }
  return emailed
}
