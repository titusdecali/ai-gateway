import { AdminInputError } from '../catalog/admin'
import type { AlertRuleRow, Db } from '../db/types'
import { NAMESPACE_PATTERN } from '../envelope'
import { setSetting } from '../settings'
import type { Metric, ScopeType, TimeWindow } from '../spend'

export interface NewAlertRule {
  name: string
  kind: 'alert' | 'cap'
  scopeType: ScopeType
  scopeValue: string | null
  metric: Metric
  window: TimeWindow
  threshold: number
  recipients: string[]
  notifyOwner: boolean
  /** Defaults to true on create. */
  enabled?: boolean
}

const KINDS = ['alert', 'cap']
const SCOPE_TYPES = ['all', 'namespace', 'actor', 'owner', 'provider', 'model']
const METRICS = ['spend', 'calls']
const WINDOWS = ['hour', 'day', 'month']
const MAX_NAME = 100
// A rule mails a small team. More than this is a mistake or a mailing list, which should be one address.
const MAX_RECIPIENTS = 20
// Scope values are names and ids. This stops a huge string from being stored and put into a link.
const MAX_SCOPE_VALUE = 200
// No list separators, quotes, brackets, or whitespace: one rule address is one plain mailbox, and a stored value cannot add header lines.
const EMAIL_PATTERN = /^[^@\s,;<>"()]+@[^@\s,;<>"()]+\.[^@\s,;<>"()]+$/
// Control characters in a name or scope value would reach email subjects and links.
const CONTROL_CHARS = /[\x00-\x1f\x7f]/

function validate(r: NewAlertRule): void {
  if (typeof r.name !== 'string' || r.name.length < 1 || r.name.length > MAX_NAME) throw new AdminInputError(`The name must be 1 to ${MAX_NAME} characters.`)
  if (CONTROL_CHARS.test(r.name)) throw new AdminInputError('The name must not hold control characters.')
  if (!KINDS.includes(r.kind)) throw new AdminInputError(`The kind must be one of: ${KINDS.join(', ')}.`)
  if (!SCOPE_TYPES.includes(r.scopeType)) throw new AdminInputError(`The scope type must be one of: ${SCOPE_TYPES.join(', ')}.`)
  if (!METRICS.includes(r.metric)) throw new AdminInputError(`The metric must be one of: ${METRICS.join(', ')}.`)
  if (!WINDOWS.includes(r.window)) throw new AdminInputError(`The window must be one of: ${WINDOWS.join(', ')}.`)
  if (r.scopeType === 'all') {
    if (r.scopeValue !== null) throw new AdminInputError("Scope 'all' takes no value.")
  } else {
    if (typeof r.scopeValue !== 'string' || r.scopeValue.length === 0) throw new AdminInputError(`The scope value is required for scope '${r.scopeType}'.`)
    if (CONTROL_CHARS.test(r.scopeValue)) throw new AdminInputError('The scope value must not hold control characters.')
    if (r.scopeValue.length > MAX_SCOPE_VALUE) throw new AdminInputError(`The scope value must be at most ${MAX_SCOPE_VALUE} characters.`)
    if (r.scopeType === 'namespace' && r.scopeValue !== '*' && !NAMESPACE_PATTERN.test(r.scopeValue)) {
      throw new AdminInputError(`"${r.scopeValue}" is not a valid namespace. Use a namespace name or *.`)
    }
  }
  if (typeof r.threshold !== 'number' || !Number.isFinite(r.threshold) || r.threshold <= 0) throw new AdminInputError('The threshold must be a number above 0.')
  if (r.metric === 'calls' && !Number.isInteger(r.threshold)) throw new AdminInputError('A calls threshold must be a whole number.')
  if (!Array.isArray(r.recipients)) throw new AdminInputError('The recipients must be a list.')
  if (r.recipients.length > MAX_RECIPIENTS) throw new AdminInputError(`A rule may have at most ${MAX_RECIPIENTS} recipients.`)
  for (const a of r.recipients) {
    if (typeof a !== 'string' || !EMAIL_PATTERN.test(a)) throw new AdminInputError(`"${String(a)}" is not an email address.`)
  }
  if (r.recipients.length === 0 && !r.notifyOwner) throw new AdminInputError('A rule needs at least one recipient or notify owner.')
  // Only an actor or an owner scope has an owner to find.
  if (r.recipients.length === 0 && r.scopeType !== 'actor' && r.scopeType !== 'owner') {
    throw new AdminInputError('Notify owner needs scope actor or owner when the rule has no recipients.')
  }
}

export async function createAlertRule(db: Db, r: NewAlertRule, now: number): Promise<string> {
  validate(r)
  const id = crypto.randomUUID()
  await db.insertInto('alert_rules').values({
    id, name: r.name, kind: r.kind, scope_type: r.scopeType, scope_value: r.scopeValue, metric: r.metric, time_window: r.window,
    threshold: r.threshold, recipients: JSON.stringify(r.recipients), notify_owner: r.notifyOwner ? 1 : 0,
    enabled: r.enabled === false ? 0 : 1, created_at: now,
  }).execute()
  return id
}

function toNew(row: AlertRuleRow): NewAlertRule {
  return {
    name: row.name, kind: row.kind, scopeType: row.scope_type, scopeValue: row.scope_value, metric: row.metric, window: row.time_window,
    threshold: row.threshold, recipients: JSON.parse(row.recipients) as string[], notifyOwner: row.notify_owner === 1, enabled: row.enabled === 1,
  }
}

async function requireRule(db: Db, id: string): Promise<AlertRuleRow> {
  const row = await db.selectFrom('alert_rules').selectAll().where('id', '=', id).executeTakeFirst()
  if (!row) throw new AdminInputError(`No alert rule with id "${id}".`)
  return row
}

export async function updateAlertRule(db: Db, id: string, patch: Partial<NewAlertRule>): Promise<void> {
  const row = await requireRule(db, id)
  const next: NewAlertRule = { ...toNew(row), ...patch }
  validate(next)
  await db.updateTable('alert_rules').set({
    name: next.name, kind: next.kind, scope_type: next.scopeType, scope_value: next.scopeValue, metric: next.metric, time_window: next.window,
    threshold: next.threshold, recipients: JSON.stringify(next.recipients), notify_owner: next.notifyOwner ? 1 : 0, enabled: next.enabled === false ? 0 : 1,
  }).where('id', '=', id).execute()
  // State kept for another scope, metric, or window would compare unlike numbers. A disabled rule keeps no state either,
  // so turning it on again starts clean.
  const disabled = row.enabled === 1 && next.enabled === false
  if (disabled || row.scope_type !== next.scopeType || row.scope_value !== next.scopeValue || row.metric !== next.metric || row.time_window !== next.window) {
    await deleteStateOf(db, id)
  }
}

/** State keys of a rule start with '<rule id>|'. substr is used instead of LIKE so no character in the id acts as a wildcard. */
async function deleteStateOf(db: Db, id: string): Promise<void> {
  const prefix = `${id}|`
  await db.deleteFrom('alert_state').where((eb) => eb(eb.fn('substr', ['state_key', eb.val(1), eb.val(prefix.length)]), '=', prefix)).execute()
}

export async function deleteAlertRule(db: Db, id: string): Promise<void> {
  await requireRule(db, id)
  await deleteStateOf(db, id)
  await db.deleteFrom('alert_rules').where('id', '=', id).execute()
}

export async function setUnusualSettings(db: Db, s: { enabled: boolean; multiplier: number; floorUsd: number }, now: number): Promise<void> {
  if (typeof s.enabled !== 'boolean') throw new AdminInputError('Enabled must be true or false.')
  if (!Number.isFinite(s.multiplier) || s.multiplier <= 1) throw new AdminInputError('The multiplier must be above 1.')
  if (!Number.isFinite(s.floorUsd) || s.floorUsd < 0) throw new AdminInputError('The floor must be 0 or more.')
  await setSetting(db, 'alerts.unusual', { enabled: s.enabled, multiplier: s.multiplier, floorUsd: s.floorUsd }, now)
}
