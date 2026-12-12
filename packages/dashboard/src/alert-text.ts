// Alert rules and caps: their shapes, and the sentence the rule panel writes while it is filled in.
// The sentence uses the same facts the gateway's alert email uses (src/alerts/message.ts): the scope,
// the metric, the amount and the calendar window in UTC.

import { count, money, plural, shortDate } from './format'
import { t } from './i18n'

export type AlertKind = 'alert' | 'cap'
export type ScopeType = 'all' | 'namespace' | 'actor' | 'owner' | 'provider' | 'model'
export type Metric = 'spend' | 'calls'
export type TimeWindow = 'hour' | 'day' | 'month'

/** Turns a caller or owner id into the person's name for display. The other scope types already show a name. */
export type ScopeNameResolver = (scopeType: Exclude<ScopeType, 'all'>, value: string) => string

/** The answer of GET /alert-rules, one row. */
export interface AlertRule {
  id: string; name: string; kind: AlertKind
  scopeType: ScopeType
  /** null for scope "all"; "*" for each one of the type on its own; else one name or id. */
  scopeValue: string | null
  metric: Metric; window: TimeWindow; threshold: number
  recipients: string[]; notifyOwner: boolean; enabled: boolean; createdAt: number
  /** Spend or calls so far in the current window; null for a '*' rule ("each one on its own"). Older gateways leave it out. */
  current?: number | null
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
  namespace: 'any app', actor: 'any caller', owner: 'any owner', provider: 'any provider', model: 'any model',
}
const NAMED_TEXT: Record<Exclude<ScopeType, 'all'>, string> = {
  namespace: 'app {name}', actor: 'caller {name}', owner: 'owner {name}', provider: 'provider {name}', model: 'model {name}',
}
const UNNAMED_TEXT: Record<Exclude<ScopeType, 'all'>, string> = {
  namespace: 'an app not named yet', actor: 'a caller not named yet', owner: 'an owner not named yet',
  provider: 'a provider not named yet', model: 'a model not named yet',
}

/**
 * Who is measured: "the gateway", "any caller", "app billing", "a caller not named yet".
 * `resolveName` turns a caller or owner id into a person's name; the other scope types already show one.
 */
export function subjectText(scopeType: ScopeType, scopeValue: string | null, resolveName?: ScopeNameResolver): string {
  if (scopeType === 'all') return t('the gateway')
  const v = scopeValue?.trim() ?? ''
  if (v === '*') return t(ANY_TEXT[scopeType])
  if (v === '') return t(UNNAMED_TEXT[scopeType])
  return t(NAMED_TEXT[scopeType], { name: resolveName ? resolveName(scopeType, v) : v })
}

/** An event's scope text ("actor ana", "all usage") in the current language. */
export function eventScopeText(scope: string, resolveName?: ScopeNameResolver): string {
  const s = parseEventScope(scope)
  if (s.type !== 'all') return subjectText(s.type, s.value, resolveName)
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
  if (input.notifyOwner) who.push(input.scopeType === 'actor' ? t("the automated app's owner") : t('the owner'))
  return who.length === 0 ? t('no one yet') : listText(who)
}

/**
 * The rule as one sentence.
 *   alert: "Email <address> when any caller passes $50 in a day."
 *   cap:   "Block calls when app billing reaches $200 in a month, and email <address>."
 * `emailOff` leaves the email out, because no email can go out: the page says so once, above the list.
 */
export function alertSentence(r: SentenceInput, resolveName?: ScopeNameResolver, emailOff = false): string {
  const subject = subjectText(r.scopeType, r.scopeValue, resolveName)
  const amount = amountText(r.metric, r.threshold)
  const when = t(WINDOW_TEXT[r.window])
  const to = recipientsText(r)
  // Whole sentences, so Korean can order the clauses its own way.
  if (emailOff) {
    if (r.kind === 'cap') return t('Block calls when {subject} reaches {amount} {when}.', { subject, amount, when })
    return t('Show an alert on this page when {subject} passes {amount} {when}.', { subject, amount, when })
  }
  if (r.kind === 'cap') return t('Block calls when {subject} reaches {amount} {when}, and email {to}.', { subject, amount, when, to })
  return t('Email {to} when {subject} passes {amount} {when}.', { to, subject, amount, when })
}

/** A name for a rule saved without one, made from what it watches and its limit: "App billing $20 a month". */
export function ruleAutoName(r: Pick<SentenceInput, 'scopeType' | 'scopeValue' | 'metric' | 'window' | 'threshold'>, resolveName?: ScopeNameResolver): string {
  const subject = subjectText(r.scopeType, r.scopeValue, resolveName)
  const limit = r.threshold === null ? '' : ` ${limitText(r.metric, r.threshold, r.window)}`
  return `${subject.charAt(0).toUpperCase()}${subject.slice(1)}${limit}`.slice(0, 100)
}

const USAGE_TEXT: Record<TimeWindow, string> = { hour: '{current} of {limit} this hour', day: '{current} of {limit} today', month: '{current} of {limit} this month' }

/**
 * How far a rule is into its current window, for the meter: "$0.41 of $0.75 today", "412 of 1,000 calls this hour".
 * Null when the gateway has no single figure (a '*' rule, or an older gateway).
 */
export function usageText(r: Pick<AlertRule, 'metric' | 'threshold' | 'window' | 'current'>): string | null {
  if (r.current === null || r.current === undefined) return null
  const current = r.metric === 'spend' ? money(r.current) : count(r.current)
  return t(USAGE_TEXT[r.window], { current, limit: amountText(r.metric, r.threshold) })
}

/** The share of the limit used so far, 0 and up (over 100 when a running call pushed it past). */
export function usagePercent(r: Pick<AlertRule, 'threshold' | 'current'>): number | null {
  if (r.current === null || r.current === undefined || !(r.threshold > 0)) return null
  return (r.current / r.threshold) * 100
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

/** End of the calendar window (UTC) that holds `time`: the start of the next one. A cap's block lifts here. */
export function windowEnd(time: number, window: TimeWindow): number {
  const d = new Date(windowStart(time, window))
  if (window === 'hour') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() + 1)
  if (window === 'day') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
}

/** A window's end as a person reads it: "00:00 UTC", or with the date when that is more than a day off. */
function windowEndText(time: number, window: TimeWindow): string {
  const end = windowEnd(time, window)
  const d = new Date(end)
  const clock = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  if (window === 'month') return t('{day} {time} UTC', { day: shortDate(end, { utc: true }), time: clock })
  return t('{time} UTC', { time: clock })
}

// "daily"/"hourly"/"monthly" as one word, dropped into the breach sentences below. Word order inside
// those sentences stays the same across windows in both languages, so one word per window is enough
// here; it does not need a whole sentence per window the way CAP_WHY_TEXT above does.
const WINDOW_ADJ_TEXT: Record<TimeWindow, string> = { hour: 'hourly', day: 'daily', month: 'monthly' }

// The "Last alerts" row sentence for a breach, one whole sentence per kind, metric and named/gateway-wide
// scope, so Korean can order each freely. A spending limit blocks calls until the window ends; an alert
// only emails and calls go on.
const BREACH_TEXT: Record<AlertKind, Record<Metric, { named: string; all: string }>> = {
  cap: {
    spend: {
      named: '{name} spent {value}, over its {limit} {windowAdj} limit. Its calls are blocked until {end}.',
      all: 'Spend reached {value}, over the {limit} {windowAdj} limit. Calls are blocked until {end}.',
    },
    calls: {
      named: '{name} made {value}, over its {limit} {windowAdj} limit. Its calls are blocked until {end}.',
      all: 'Calls reached {value}, over the {limit} {windowAdj} limit. Calls are blocked until {end}.',
    },
  },
  alert: {
    spend: {
      named: '{name} spent {value}, over its {limit} {windowAdj} alert. Calls go on.',
      all: 'Spend reached {value}, over the {limit} {windowAdj} alert. Calls go on.',
    },
    calls: {
      named: '{name} made {value}, over its {limit} {windowAdj} alert. Calls go on.',
      all: 'Calls reached {value}, over the {limit} {windowAdj} alert. Calls go on.',
    },
  },
}

/**
 * The "Last alerts" row sentence for a breach event: who passed the limit, by how much, and what
 * happens next. Call only when the rule that fired it still exists; a deleted rule's metric, window
 * and kind are unknown, so the caller falls back to the plain scope/value/limit line for those.
 */
export function breachText(e: AlertEvent, rule: AlertRule, resolveName?: ScopeNameResolver): string {
  const s = parseEventScope(e.scope)
  const name = s.type !== 'all' && s.value ? (resolveName ? resolveName(s.type, s.value) : s.value) : null
  const value = amountText(rule.metric, e.value)
  const limit = amountText(rule.metric, e.threshold)
  const windowAdj = t(WINDOW_ADJ_TEXT[rule.window])
  const variant = BREACH_TEXT[rule.kind][rule.metric]
  if (rule.kind === 'cap') {
    const end = windowEndText(e.time, rule.window)
    return t(name ? variant.named : variant.all, { name: name ?? '', value, limit, windowAdj, end })
  }
  return t(name ? variant.named : variant.all, { name: name ?? '', value, limit, windowAdj })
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
