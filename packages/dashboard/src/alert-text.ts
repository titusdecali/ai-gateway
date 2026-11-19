// Alert rules and caps: their shapes, and the sentence the rule panel writes while it is filled in.
// The sentence uses the same facts the gateway's alert email uses (src/alerts/message.ts): the scope,
// the metric, the amount and the calendar window in UTC.

import { count, money, plural } from './format'
import { t } from './i18n'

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
  if (n === null || !Number.isFinite(n) || n <= 0) return metric === 'spend' ? t('an amount') : t('a number of calls')
  if (metric === 'calls') return plural(n, 'call')
  return Number.isInteger(n) ? `$${count(n)}` : money(n)
}

// Each scope type has three whole phrases, so Korean can put the name and the noun in its own order.
const ANY_TEXT: Record<Exclude<ScopeType, 'all'>, string> = {
  namespace: 'any namespace', actor: 'any actor', owner: 'any owner', provider: 'any provider', model: 'any model',
}
const NAMED_TEXT: Record<Exclude<ScopeType, 'all'>, string> = {
  namespace: 'namespace {name}', actor: 'actor {name}', owner: 'owner {name}', provider: 'provider {name}', model: 'model {name}',
}
const UNNAMED_TEXT: Record<Exclude<ScopeType, 'all'>, string> = {
  namespace: 'a namespace not named yet', actor: 'an actor not named yet', owner: 'an owner not named yet',
  provider: 'a provider not named yet', model: 'a model not named yet',
}

/** Who is measured: "the gateway", "any actor", "namespace billing", "an actor not named yet". */
export function subjectText(scopeType: ScopeType, scopeValue: string | null): string {
  if (scopeType === 'all') return t('the gateway')
  const v = scopeValue?.trim() ?? ''
  if (v === '*') return t(ANY_TEXT[scopeType])
  if (v === '') return t(UNNAMED_TEXT[scopeType])
  return t(NAMED_TEXT[scopeType], { name: v })
}

/** An event's scope text ("actor ana", "all usage") in the current language. */
export function eventScopeText(scope: string): string {
  const s = parseEventScope(scope)
  if (s.type !== 'all') return subjectText(s.type, s.value)
  return scope === 'all usage' ? t('all usage') : scope
}

const WINDOW_TEXT: Record<TimeWindow, string> = { hour: 'in an hour', day: 'in a day', month: 'in a month' }
const LIMIT_TEXT: Record<TimeWindow, string> = { hour: '{amount} an hour', day: '{amount} a day', month: '{amount} a month' }

/** "a", "a and b", "a, b and c", "a, b and 3 others". */
function listText(items: string[]): string {
  const [a, b, c] = items
  if (items.length === 0) return ''
  if (items.length === 1) return a!
  if (items.length === 2) return t('{a} and {b}', { a: a!, b: b! })
  if (items.length === 3) return t('{a}, {b} and {c}', { a: a!, b: b!, c: c! })
  return t('{a}, {b} and {n} others', { a: a!, b: b!, n: items.length - 2 })
}

/** Who gets the email: the listed addresses, then the owner when "notify owner" is on. */
export function recipientsText(input: Pick<SentenceInput, 'recipients' | 'notifyOwner' | 'scopeType'>): string {
  const who = input.recipients.map((r) => r.trim()).filter(Boolean)
  if (input.notifyOwner) who.push(input.scopeType === 'actor' ? t("the agent's owner") : t('the owner'))
  return who.length === 0 ? t('no one yet') : listText(who)
}

/**
 * The rule as one sentence.
 *   alert: "Email <address> when any actor passes $50 in a day."
 *   cap:   "Block calls when namespace billing reaches $200 in a month, and email <address>."
 */
export function alertSentence(r: SentenceInput): string {
  const subject = subjectText(r.scopeType, r.scopeValue)
  const amount = amountText(r.metric, r.threshold)
  const when = t(WINDOW_TEXT[r.window])
  const to = recipientsText(r)
  // Two whole sentences, so Korean can order the clauses its own way.
  if (r.kind === 'cap') return t('Block calls when {subject} reaches {amount} {when}, and email {to}.', { subject, amount, when, to })
  return t('Email {to} when {subject} passes {amount} {when}.', { to, subject, amount, when })
}

/** The limit as a table cell: "$50 a day", "1,000 calls an hour". */
export function limitText(metric: Metric, threshold: number, window: TimeWindow): string {
  return t(LIMIT_TEXT[window], { amount: amountText(metric, threshold) })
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
