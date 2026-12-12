import type { AlertRuleRow, Db } from './db/types'
import { fail, type GatewayError } from './errors'
import { measure, measureEach, measureOwner, nextWindowStart, tokenSpend, windowStart, type TimeWindow } from './spend'
import type { AuthedToken } from './tokens'

// Caps are checked in the call path before routing. Spend is read from call_logs only (spend.ts).
// A call that is still running is not counted, so spend can pass a cap by the cost of calls in flight.

/** One cap that was reached. The error text is built from this. It holds no amounts. */
export interface BudgetHit { window: TimeWindow; scopeText: string; resetAt: number }

/** Models cut from routing because a provider cap or a model cap is reached. */
export interface Blocked {
  providers: Set<string>
  models: Set<string>
  /** The first cap reached for each blocked name, as 'provider:<name>' or 'model:<id>'. */
  hits: Map<string, BudgetHit>
}

export function budgetError(hit: BudgetHit): GatewayError {
  return fail(
    'budget_exceeded',
    `The ${hit.window} budget for ${hit.scopeText} is used up.`,
    `It resets at ${new Date(hit.resetAt).toISOString().slice(0, 19)}Z. An admin can raise the cap.`,
  )
}

/**
 * The error for a call whose models were all cut by caps. It names the cap that removed `first`,
 * the first model this call would have used: the model's own cap, else its provider's cap.
 */
export function blockedError(blocked: Blocked, first?: { id: string; provider: string }): GatewayError {
  const hit = (first && (blocked.hits.get(`model:${first.id}`) ?? blocked.hits.get(`provider:${first.provider}`)))
    ?? blocked.hits.values().next().value
  // A Blocked with names always has a hit. This guards a hand-built value.
  return hit ? budgetError(hit) : fail('internal_error', 'The gateway hit an internal error.', 'Try again.')
}

export const noneBlocked = (b: Blocked | undefined): boolean => !b || (b.providers.size === 0 && b.models.size === 0)

/** Every enabled cap rule. One small query. Pass the result to the two functions below to avoid a second query. */
export async function loadCapRules(db: Db): Promise<AlertRuleRow[]> {
  const rows = await db.selectFrom('alert_rules').selectAll()
    .where('kind', '=', 'cap').where('enabled', '=', 1)
    .orderBy('created_at').orderBy('id').execute()
  // Bad data is skipped: a threshold of 0 or less would block every call, and a scope that needs a
  // value but has none cannot be measured. Neither is what an admin means, so neither blocks.
  return rows.filter((r) => r.threshold > 0 && (r.scope_type === 'all' || r.scope_value !== null))
}

const hitFor = (rule: Pick<AlertRuleRow, 'time_window'>, now: number, scopeText: string): BudgetHit =>
  ({ window: rule.time_window, scopeText, resetAt: nextWindowStart(now, rule.time_window) })

/** The owner of a call: the agent's owner, or for a human token the person themselves. */
function ownerOf(token: AuthedToken): string | null {
  return token.ownerId ?? (token.actorType === 'human' ? token.actorId : null)
}

/**
 * Rejects the call with budget_exceeded when a token cap or a cap rule that covers it is reached.
 * Rules for a provider or a model are not checked here. The model is not known yet; see blockedByCaps.
 */
export async function checkBudgets(
  db: Db, token: AuthedToken, req: { namespace: string }, now: number, rules?: AlertRuleRow[],
): Promise<void> {
  // Token caps. Reached means spend >= cap.
  if (token.dailyCapUsd !== null && await tokenSpend(db, token.id, windowStart(now, 'day')) >= token.dailyCapUsd) {
    throw budgetError({ window: 'day', scopeText: 'this token', resetAt: nextWindowStart(now, 'day') })
  }
  if (token.monthlyCapUsd !== null && await tokenSpend(db, token.id, windowStart(now, 'month')) >= token.monthlyCapUsd) {
    throw budgetError({ window: 'month', scopeText: 'this token', resetAt: nextWindowStart(now, 'month') })
  }

  const reached = await reachedCap(db, { namespace: req.namespace, actorId: token.actorId, owner: ownerOf(token) }, now, rules)
  if (reached) throw budgetError(reached.hit)
}

/**
 * The first whole-gateway, namespace, actor or owner cap rule that covers a call and is reached, or null.
 * checkBudgets reads caps through this, and so do the gateway's own model calls (admin/insights.ts),
 * which have no token but must stop at the same limits.
 */
export async function reachedCap(
  db: Db, call: { namespace: string; actorId: string; owner: string | null }, now: number, rules?: AlertRuleRow[],
): Promise<{ rule: AlertRuleRow; hit: BudgetHit } | null> {
  for (const rule of rules ?? await loadCapRules(db)) {
    const text = coverText(rule, call.actorId, call.namespace, call.owner)
    if (text === null) continue
    const from = windowStart(now, rule.time_window)
    const to = nextWindowStart(now, rule.time_window)
    const used = await usedBy(db, rule, text.value, from, to, text.exact)
    if (used >= rule.threshold) return { rule, hit: hitFor(rule, now, text.text) }
  }
  return null
}

/**
 * What a cap rule means for this call: the value to measure and the words for the error.
 * Null when the rule does not cover this call, and for provider and model rules.
 */
function coverText(rule: AlertRuleRow, actorId: string, namespace: string, owner: string | null): { value: string | null; text: string; exact?: true } | null {
  const v = rule.scope_value
  switch (rule.scope_type) {
    case 'all':
      return { value: null, text: 'the whole business' }
    case 'namespace': {
      if (v === null) return null
      const name = v === '*' ? namespace : v
      // "billing" covers "billing" and "billing.*", not "billing2".
      if (namespace !== name && !namespace.startsWith(`${name}.`)) return null
      // A '*' rule is for this exact namespace. Spend of its children belongs to the children.
      return { value: name, text: `namespace "${name}"`, ...(v === '*' ? { exact: true as const } : {}) }
    }
    case 'actor':
      if (v === null || (v !== '*' && v !== actorId)) return null
      return { value: actorId, text: `actor "${actorId}"` }
    case 'owner':
      if (v === null || owner === null || (v !== '*' && v !== owner)) return null
      return { value: owner, text: `owner "${owner}"` }
    default:
      return null
  }
}

async function usedBy(db: Db, rule: AlertRuleRow, value: string | null, from: number, to: number, exact?: true): Promise<number> {
  if (rule.scope_type === 'owner' && value !== null) return measureOwner(db, value, rule.metric, from, to)
  return measure(db, { type: rule.scope_type, value, ...(exact ? { exact } : {}) }, rule.metric, from, to)
}

/**
 * The providers and models whose cap is reached now. Routing leaves their models out.
 * A rule with value '*' is checked for each provider or model on its own.
 * Costs no query when `rules` is passed and holds no provider or model rule.
 */
export async function blockedByCaps(db: Db, now: number, rules?: AlertRuleRow[]): Promise<Blocked> {
  const blocked: Blocked = { providers: new Set(), models: new Set(), hits: new Map() }
  for (const rule of rules ?? await loadCapRules(db)) {
    if (rule.scope_type !== 'provider' && rule.scope_type !== 'model') continue
    const type = rule.scope_type
    const from = windowStart(now, rule.time_window)
    const to = nextWindowStart(now, rule.time_window)
    let over: string[]
    if (rule.scope_value === '*') {
      over = [...(await measureEach(db, type, rule.metric, from, to))].filter(([, n]) => n >= rule.threshold).map(([k]) => k)
    } else if (rule.scope_value !== null) {
      over = (await measure(db, { type, value: rule.scope_value }, rule.metric, from, to)) >= rule.threshold ? [rule.scope_value] : []
    } else {
      over = []
    }
    for (const name of over) {
      (type === 'provider' ? blocked.providers : blocked.models).add(name)
      const key = `${type}:${name}`
      if (!blocked.hits.has(key)) blocked.hits.set(key, hitFor(rule, now, `${type} "${name}"`))
    }
  }
  return blocked
}
