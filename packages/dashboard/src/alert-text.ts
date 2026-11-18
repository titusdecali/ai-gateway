// Alert rules and caps: their shapes, and the sentence the rule panel writes while it is filled in.
// The sentence uses the same facts the gateway's alert email uses (src/alerts/message.ts): the scope,
// the metric, the amount and the calendar window in UTC.

import { count, money } from './format'

export type AlertKind = 'alert' | 'cap'
export type ScopeType = 'all' | 'namespace' | 'actor' | 'owner' | 'provider' | 'model'
export type Metric = 'spend' | 'calls'
export type TimeWindow = 'hour' | 'day' | 'month'

/** The answer of GET /alert-rules, one row. */
export interface AlertRule {
  id: string; name: string; kind: AlertKind
  scopeType: ScopeType
  /** null for scope "all"; "*" for each one of the type on its own; else one name or id. */
  scopeValue: string | null
  metric: Metric; window: TimeWindow; threshold: number
  recipients: string[]; notifyOwner: boolean; enabled: boolean; createdAt: number
}

/** The answer of GET /alert-events, one row. */
export interface AlertEvent {
  id: string; time: number; ruleId: string | null
  kind: 'breach' | 'recovery' | 'unusual'
  /** "all usage", or "<scope type> <value>" such as "actor ana". */
  scope: string
  value: number; threshold: number
  emailed: boolean
  /** Why no email went out: "email is not set up", "no recipients", an HTTP status, or a send error name. */
  emailError: string | null
}

export interface UnusualSettings { enabled: boolean; multiplier: number; floorUsd: number }

/** The parts of a rule the sentence needs. Values may be missing while the form is being filled in. */
export interface SentenceInput {
  kind: AlertKind
  scopeType: ScopeType
  scopeValue: string | null
  metric: Metric
  window: TimeWindow
  threshold: number | null
  recipients: string[]
  notifyOwner: boolean
}

export const SCOPE_NOUN: Record<Exclude<ScopeType, 'all'>, string> = {
  namespace: 'namespace', actor: 'actor', owner: 'owner', provider: 'provider', model: 'model',
}

/** "$50" for whole dollars, "$12.50" otherwise. */
export function amountText(metric: Metric, n: number | null): string {
  if (n === null || !Number.isFinite(n) || n <= 0) return metric === 'spend' ? 'an amount' : 'a number of calls'
  if (metric === 'calls') return `${count(n)} ${n === 1 ? 'call' : 'calls'}`
  return Number.isInteger(n) ? `$${count(n)}` : money(n)
}

/** Who is measured: "the gateway", "any actor", "namespace billing", "an actor not named yet". */
export function subjectText(scopeType: ScopeType, scopeValue: string | null): string {
  if (scopeType === 'all') return 'the gateway'
  const noun = SCOPE_NOUN[scopeType]
  const v = scopeValue?.trim() ?? ''
  if (v === '*') return `any ${noun}`
  if (v === '') return `${noun === 'actor' || noun === 'owner' ? 'an' : 'a'} ${noun} not named yet`
  return `${noun} ${v}`
}

const WINDOW_TEXT: Record<TimeWindow, string> = { hour: 'in an hour', day: 'in a day', month: 'in a month' }

/** "a", "a and b", "a, b and c", "a, b and 3 others". */
function listText(items: string[]): string {
  if (items.length <= 3) return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
  return `${items.slice(0, 2).join(', ')} and ${items.length - 2} others`
}

/** Who gets the email: the listed addresses, then the owner when "notify owner" is on. */
export function recipientsText(input: Pick<SentenceInput, 'recipients' | 'notifyOwner' | 'scopeType'>): string {
  const who = input.recipients.map((r) => r.trim()).filter(Boolean)
  if (input.notifyOwner) who.push(input.scopeType === 'actor' ? "the agent's owner" : 'the owner')
  return who.length === 0 ? 'no one yet' : listText(who)
}

/**
 * The rule as one sentence.
 *   alert: "Email <address> when any actor passes $50 in a day."
 *   cap:   "Block calls when namespace billing reaches $200 in a month, and email <address>."
 */
export function alertSentence(r: SentenceInput): string {
  const subject = subjectText(r.scopeType, r.scopeValue)
  const amount = amountText(r.metric, r.threshold)
  const when = WINDOW_TEXT[r.window]
  const to = recipientsText(r)
  if (r.kind === 'cap') return `Block calls when ${subject} reaches ${amount} ${when}, and email ${to}.`
  return `Email ${to} when ${subject} passes ${amount} ${when}.`
}

/** The limit as a table cell: "$50 a day", "1,000 calls an hour". */
export function limitText(metric: Metric, threshold: number, window: TimeWindow): string {
  return `${amountText(metric, threshold)} ${window === 'hour' ? 'an hour' : `a ${window}`}`
}

/** Splits an event's scope text ("actor ana", "all usage") into a type and a value. */
export function parseEventScope(scope: string): { type: ScopeType; value: string | null } {
  const i = scope.indexOf(' ')
  const type = scope.slice(0, i) as ScopeType
  if (i > 0 && type in SCOPE_NOUN) return { type, value: scope.slice(i + 1) }
  return { type: 'all', value: null }
}

/** Start of the calendar window (UTC) that holds `time`. Caps and alerts count in these windows. */
export function windowStart(time: number, window: TimeWindow): number {
  const d = new Date(time)
  if (window === 'hour') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours())
  if (window === 'day') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
}

/**
 * The Logs view for an event, built the way the alert email builds its link:
 * /logs?from=<window start>&to=<event time>&<scope type>=<value>.
 * Unusual usage is checked on the last complete hour, so its view is the hour before the event.
 */
export function eventLogsQuery(e: AlertEvent, window: TimeWindow | null): Record<string, string> {
  const HOUR_MS = 3_600_000
  const hour = windowStart(e.time, 'hour')
  const [from, to] = e.kind === 'unusual' ? [hour - HOUR_MS, hour] : [windowStart(e.time, window ?? 'day'), e.time]
  const q: Record<string, string> = { from: String(from), to: String(to) }
  const s = parseEventScope(e.scope)
  if (s.type !== 'all' && s.value !== null) q[s.type] = s.value
  return q
}
