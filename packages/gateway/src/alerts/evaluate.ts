import type { AlertRuleRow, AlertStateRow, Db } from '../db/types'
import { EmailError } from '../email/types'
import type { Deps } from '../pipeline'
import { measure, measureEach, measureOwner, nextWindowStart, topBy, windowStart, type Scope } from '../spend'
import { alertEmail, scopeText, summaryEmail, type AlertFacts } from './message'

/**
 * A scope value gets at most one email per hour, of any kind. A breach inside a window is emailed once.
 * A breach that comes less than an hour after another email waits until the hour has passed.
 */
export const ALERT_EMAIL_COOLDOWN_MS = 60 * 60 * 1000
/**
 * Most single emails one rule sends in one run, for breaches and again for recoveries. A '*' rule can cross
 * for hundreds of values at once (a bad deploy, a new month). The rest go in one summary email.
 * Ten is a screenful of mail an admin can still read.
 */
export const MAX_EMAILS_PER_RULE_PER_RUN = 10
/** Stored on events of values that were over the limit and had nobody to send the summary to. */
const OVER_LIMIT_ERROR = 'over the per-run email limit'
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
  // One reading of the clock per rule: the window, the state writes, and the events all use it.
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
  } else if (rule.scope_value === null) {
    return // A rule that needs a value and has none cannot be measured.
  } else if (rule.scope_value !== '*') {
    const value = rule.scope_type === 'owner'
      ? await measureOwner(db, rule.scope_value, rule.metric, ws, end)
      : await measure(db, { type: rule.scope_type, value: rule.scope_value }, rule.metric, ws, end)
    checks.push({ scopeValue: rule.scope_value, value })
  } else {
    // '*' means each value on its own. The namespace is the exact name here, not a prefix.
    const each = await measureEach(db, rule.scope_type, rule.metric, ws, end)
    const seen = new Set<string>()
    // Sorted, so the same ten values get their own email on every run.
    for (const [value, n] of [...each].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      // A value under the threshold with no state needs nothing.
      if (n >= rule.threshold || states.has(stateKey(rule, value))) { checks.push({ scopeValue: value, value: n }); seen.add(value) }
    }
    // A value with state but no rows in this window has cleared.
    for (const s of stateRows) {
      const value = s.state_key.slice(prefix.length)
      if (!seen.has(value)) checks.push({ scopeValue: value, value: 0 })
    }
  }
  const budget: Budget = { breach: { used: 0, over: [] }, recovery: { used: 0, over: [] } }
  for (const c of checks) await checkOne(deps, from, rule, c.scopeValue, c.value, states.get(stateKey(rule, c.scopeValue)), ws, now, result, budget)
  await sendSummary(deps, from, rule, 'breach', budget.breach.over, result)
  await sendSummary(deps, from, rule, 'recovery', budget.recovery.over, result)
}

/** What one rule has sent in this run. `over` holds the values that did not fit under the limit. */
interface Lane { used: number; over: Ctx[] }
interface Budget { breach: Lane; recovery: Lane }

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

/** Deletes the state of a scope that cleared. Returns true when this run did the delete. */
async function clearState(db: Db, key: string, old: AlertStateRow): Promise<boolean> {
  let q = db.deleteFrom('alert_state').where('state_key', '=', key).where('breached', '=', old.breached).where('window_start', '=', old.window_start)
  q = old.last_email_at === null ? q.where('last_email_at', 'is', null) : q.where('last_email_at', '=', old.last_email_at)
  const r = await q.executeTakeFirst()
  return Number(r.numDeletedRows ?? 0) > 0
}

async function checkOne(
  deps: AlertDeps, from: string | null, rule: AlertRuleRow, scopeValue: string | null, value: number,
  old: AlertStateRow | undefined, ws: number, now: number, result: Result, budget: Budget,
): Promise<void> {
  const { db } = deps
  const key = stateKey(rule, scopeValue)
  const over = value >= rule.threshold
  const ctx: Ctx = { deps, from, rule, scopeValue, value, key, ws, now, windowEnded: false }

  if (old && old.breached === 1) {
    const windowChanged = old.window_start !== ws
    if (over) {
      // Same window: the breach email is sent once. Until it has gone out (last_email_at is null), each run tries again.
      if (!windowChanged && old.last_email_at !== null) {
        if (old.last_value !== value) await db.updateTable('alert_state').set({ last_value: value }).where('state_key', '=', key).execute()
        return
      }
      // A new window that is already over is a new breach. It gets one breach email and no recovery email.
      await breach(ctx, old, windowChanged, result, budget)
      return
    }
    // The value dropped, or a new window began under the threshold. Remove the state so cleared scopes do not pile up, and tell people.
    if (!(await clearState(db, key, old))) return
    result.recoveries++
    // After a window change, the email describes the window that ended, not the new one.
    const recovery: Ctx = windowChanged
      ? { ...ctx, value: old.last_value, ws: old.window_start, windowEnded: true }
      : ctx
    const plan = await sendPlan(recovery)
    if (!plan.unavailable && !takeSlot(budget.recovery, recovery)) return
    if (await notify(recovery, 'recovery', null, plan)) result.emails++
    return
  }

  if (!over) return
  await breach(ctx, old, true, result, budget)
}

/** True when another email for this state key (any kind) went out less than the cooldown ago. */
async function heldByCooldown(c: Ctx): Promise<boolean> {
  const row = await c.deps.db.selectFrom('alert_events').select((eb) => eb.fn.max('time').as('last'))
    .where('state_key', '=', c.key).where('emailed', '=', 1).executeTakeFirst()
  return row?.last != null && c.now - Number(row.last) < ALERT_EMAIL_COOLDOWN_MS
}

/** Counts one single email against the limit. False when the limit is used up: the value is kept for the summary. */
function takeSlot(lane: Lane, c: Ctx): boolean {
  if (lane.used >= MAX_EMAILS_PER_RULE_PER_RUN) { lane.over.push(c); return false }
  lane.used++
  return true
}

/**
 * Handles a scope that is over the threshold and has no email for this window yet.
 * `fresh` is true for a new breach (no state, or the state is from an earlier window) and false for a retry.
 */
async function breach(c: Ctx, old: AlertStateRow | undefined, fresh: boolean, result: Result, budget: Budget): Promise<void> {
  const { db } = c.deps
  const plan = await sendPlan(c)
  // A retry with nobody to tell and no way to tell them stays quiet and looks again next run.
  if (plan.unavailable && !fresh) return
  const held = !plan.unavailable && await heldByCooldown(c)
  if (held && !fresh) return
  // A held breach is recorded without an email time, so every later run tries again once the hour has passed.
  const next: NewState = { breached: 1, window_start: c.ws, last_email_at: held ? null : c.now, last_value: c.value }
  if (!(await claim(db, c.key, old, next))) return
  if (fresh) result.breaches++
  if (held) return
  if (!plan.unavailable && !takeSlot(budget.breach, c)) return
  if (await notify(c, 'breach', null, plan)) result.emails++
}

interface Ctx {
  deps: AlertDeps; from: string | null; rule: AlertRuleRow; scopeValue: string | null; value: number; key: string
  /** Start of the window the email describes. */
  ws: number
  /** The time of this check. Taken once, so claim, event, and restore all use the same number. */
  now: number
  /** True for a recovery after a window change: the email describes the window that just ended. */
  windowEnded: boolean
}

type Plan = { to: string[]; unavailable: 'no recipients' | 'email is not set up' | null }

/** Who gets the email, or why nobody can. */
async function sendPlan(c: Ctx): Promise<Plan> {
  const to = await recipientsOf(c.deps.db, c.rule, c.scopeValue)
  if (to.length === 0) return { to, unavailable: 'no recipients' }
  if (!c.deps.email || !c.from) return { to, unavailable: 'email is not set up' }
  return { to, unavailable: null }
}

function listedOf(rule: AlertRuleRow): string[] {
  try { return (JSON.parse(rule.recipients) as unknown[]).filter((a): a is string => typeof a === 'string') } catch { return [] /* stored text is always JSON; treat damage as empty */ }
}

async function recipientsOf(db: Db, rule: AlertRuleRow, scopeValue: string | null): Promise<string[]> {
  const listed = listedOf(rule)
  const ids: string[] = []
  if (rule.notify_owner === 1 && scopeValue !== null) {
    if (rule.scope_type === 'owner') ids.push(scopeValue)
    if (rule.scope_type === 'actor') {
      const row = await db.selectFrom('call_logs').select('owner_id').where('actor_id', '=', scopeValue).orderBy('time', 'desc').limit(1).executeTakeFirst()
      ids.push(row?.owner_id ?? scopeValue)
    }
  }
  const owners = ids.length === 0 ? [] : await db.selectFrom('users').select('email').where('id', 'in', ids).where('disabled_at', 'is', null).execute()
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
 * `plan` is passed when the caller already looked up the recipients.
 */
async function notify(c: Ctx, kind: 'breach' | 'recovery', restore: number | null, given?: Plan): Promise<boolean> {
  const { deps, rule, now } = c
  const { db } = deps
  const end = nextWindowStart(c.ws, rule.time_window)
  const plan = given ?? await sendPlan(c)
  let emailed = false
  let error: string | null = plan.unavailable
  if (!plan.unavailable && deps.email && c.from) {
    // A '*' namespace rule checks the exact name, so its top lists use the exact name too.
    const exact = rule.scope_type === 'namespace' && rule.scope_value === '*'
    const scope: Scope = rule.scope_type === 'all' ? { type: 'all', value: null } : { type: rule.scope_type, value: c.scopeValue, ...(exact ? { exact: true as const } : {}) }
    const facts: AlertFacts = {
      kind, ruleKind: rule.kind, ruleId: rule.id, ruleName: rule.name, metric: rule.metric, window: rule.time_window, value: c.value, threshold: rule.threshold,
      scopeType: rule.scope_type, scopeValue: c.scopeValue, windowStart: c.ws, now: c.windowEnded ? end : now, windowEnded: c.windowEnded,
      topNamespaces: await topBy(db, scope, 'namespace', c.ws, end, TOP_COUNT, rule.metric),
      topActors: await topBy(db, scope, 'actor_id', c.ws, end, TOP_COUNT, rule.metric),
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
  await recordEvent(c, kind, emailed, error)
  if (!emailed && kind === 'breach') {
    await db.updateTable('alert_state').set({ last_email_at: restore }).where('state_key', '=', c.key).where('last_email_at', '=', now).execute()
  }
  return emailed
}

/**
 * Writes the event of one email, or of one that could not go out.
 * A breach whose email did not go out is tried again on every run. Those tries update the one
 * unsent event of this window, so a sender that keeps failing does not add a row every 5 minutes.
 */
async function recordEvent(c: Ctx, kind: 'breach' | 'recovery', emailed: boolean, error: string | null): Promise<void> {
  const { db } = c.deps
  const { rule, now } = c
  const pending = kind === 'breach'
    ? await db.selectFrom('alert_events').select('id')
      .where('state_key', '=', c.key).where('kind', '=', 'breach').where('emailed', '=', 0).where('time', '>=', c.ws)
      .orderBy('time', 'desc').limit(1).executeTakeFirst()
    : undefined
  if (pending) {
    await db.updateTable('alert_events')
      .set({ time: now, value: c.value, threshold: rule.threshold, emailed: emailed ? 1 : 0, email_error: emailed ? null : error })
      .where('id', '=', pending.id).execute()
  } else {
    await db.insertInto('alert_events').values({
      id: crypto.randomUUID(), time: now, state_key: c.key, rule_id: rule.id, kind, scope: scopeText(rule.scope_type, c.scopeValue),
      value: c.value, threshold: rule.threshold, emailed: emailed ? 1 : 0, email_error: emailed ? null : error,
    }).execute()
  }
}

/**
 * One email to the rule's listed recipients for the values that were over the per-run limit.
 * Each value gets its own event. Their states count as emailed. If the summary cannot go out, a breach is
 * tried again next run, except when the rule has no listed recipients: then nobody could ever get it.
 */
async function sendSummary(deps: AlertDeps, from: string | null, rule: AlertRuleRow, kind: 'breach' | 'recovery', over: Ctx[], result: Result): Promise<void> {
  if (over.length === 0) return
  const listed = listedOf(rule)
  let emailed = false
  let error: string | null = listed.length === 0 ? OVER_LIMIT_ERROR : !deps.email || !from ? 'email is not set up' : null
  if (!error && deps.email && from) {
    const msg = summaryEmail({
      kind, ruleName: rule.name, metric: rule.metric, window: rule.time_window, threshold: rule.threshold,
      items: over.map((c) => ({ scope: scopeText(rule.scope_type, c.scopeValue), value: c.value })),
    })
    try {
      await deps.email.send({ from, to: listed, ...msg })
      emailed = true
      result.emails++
    } catch (e) {
      // Only the EmailError text is stored. Other errors may carry a URL or credential.
      error = e instanceof EmailError ? e.message : 'send failed'
    }
  }
  for (const c of over) {
    await recordEvent(c, kind, emailed, error)
    if (!emailed && kind === 'breach' && error !== OVER_LIMIT_ERROR) {
      await deps.db.updateTable('alert_state').set({ last_email_at: null }).where('state_key', '=', c.key).where('last_email_at', '=', c.now).execute()
    }
  }
}
