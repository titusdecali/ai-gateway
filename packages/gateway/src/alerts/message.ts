import type { Metric, ScopeType, TimeWindow } from '../spend'

export interface AlertFacts {
  kind: 'breach' | 'recovery'
  /** A cap blocks new calls; a plain alert only tells. */
  ruleKind?: 'alert' | 'cap'
  ruleName: string
  metric: Metric
  window: TimeWindow
  value: number
  threshold: number
  scopeType: ScopeType
  /** Null only for scope type 'all'. */
  scopeValue: string | null
  /** Start of the window, and the time of the check. Both are in the link. */
  windowStart: number
  now: number
  /** Recovery after a window change: value, tops, and times are those of the window that ended, and `now` is its end. */
  windowEnded?: boolean
  topNamespaces: { key: string; spend: number; calls: number }[]
  topActors: { key: string; spend: number; calls: number }[]
}

/**
 * Money for an email. Two decimals, except an amount under one cent, which is shown with enough
 * decimals to see it. One AI call often costs a fraction of a cent, and "$0.00" would read as nothing.
 */
export function money(n: number): string {
  if (n === 0 || Math.abs(n) >= 0.01) return `$${n.toFixed(2)}`
  // Two significant digits, at most 8 decimals, no trailing zeros.
  return `$${Number(n.toPrecision(2)).toFixed(8).replace(/0+$/, '')}`
}
const amount = (metric: Metric, n: number) => (metric === 'spend' ? money(n) : `${Math.round(n)} ${Math.round(n) === 1 ? 'call' : 'calls'}`)

/** Replaces every character that has a meaning in HTML text or in a quoted attribute. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export const scopeText = (type: ScopeType, value: string | null) => (type === 'all' || value === null ? 'all usage' : `${type} ${value}`)

/**
 * scopeText's words, as a person reads them: "app" for a namespace, "caller" for an actor. Other
 * scope types, and "all usage", read the same. The stored event scope keeps scopeText's own words,
 * since the dashboard parses it back into a type and a value.
 */
const SCOPE_WORD: Record<string, string> = { namespace: 'app', actor: 'caller' }
function forReading(scope: string): string {
  const i = scope.indexOf(' ')
  if (i <= 0) return scope
  const word = scope.slice(0, i)
  return `${SCOPE_WORD[word] ?? word} ${scope.slice(i + 1)}`
}

function link(a: AlertFacts, publicUrl: string | null): string | null {
  if (!publicUrl) return null
  let base = publicUrl
  while (base.endsWith('/')) base = base.slice(0, -1)
  const scope = a.scopeType === 'all' || a.scopeValue === null ? '' : `&${a.scopeType}=${encodeURIComponent(a.scopeValue)}`
  return `${base}/admin/logs?from=${a.windowStart}&to=${a.now}${scope}`
}

const CAP_NOTE = 'New calls in this scope are blocked until the window resets or an admin raises the spending limit.'

export function alertEmail(a: AlertFacts, publicUrl: string | null): { subject: string; text: string; html: string } {
  const scope = forReading(scopeText(a.scopeType, a.scopeValue))
  const subject = a.kind === 'breach'
    ? `[AI Gateway] ${a.ruleName}: ${scope} passed ${amount(a.metric, a.threshold)} per ${a.window}`
    : `[AI Gateway] Cleared: ${a.ruleName} (${scope})`
  const what = a.metric === 'spend' ? 'spend' : 'calls'
  const headline = a.windowEnded
    ? `Rule "${a.ruleName}" has cleared: the ${a.window} ended. The last ${what} seen for ${scope} in it was ${amount(a.metric, a.value)}. The limit is ${amount(a.metric, a.threshold)}.`
    : `Rule "${a.ruleName}"${a.kind === 'breach' ? '' : ' has cleared'}: ${what} for ${scope} is ${amount(a.metric, a.value)} this ${a.window}. The limit is ${amount(a.metric, a.threshold)}.`
  const callsText = (n: number) => `${n} ${n === 1 ? 'call' : 'calls'}`
  // A calls rule shows no money, so its text has no '$'.
  const row = (r: { key: string; spend: number; calls: number }) => (a.metric === 'spend' ? `${r.key}: ${money(r.spend)}, ${callsText(r.calls)}` : `${r.key}: ${callsText(r.calls)}`)
  const sections = [
    { title: 'Top apps', rows: a.topNamespaces },
    { title: 'Top callers', rows: a.topActors },
  ]
  const url = link(a, publicUrl)
  const since = new Date(a.windowStart).toISOString()
  const windowLine = a.windowEnded
    ? `Window: the ${a.window} (UTC) from ${since} to ${new Date(a.now).toISOString()}.`
    : `Window: this ${a.window} (UTC), since ${since}.`

  const blocked = a.kind === 'breach' && a.ruleKind === 'cap' ? CAP_NOTE : null
  const text = [
    headline,
    ...(blocked ? [blocked] : []),
    windowLine,
    ...sections.flatMap((s) => ['', `${s.title}:`, ...(s.rows.length ? s.rows.map((r) => `- ${row(r)}`) : ['- none'])]),
    ...(url ? ['', `Open in the dashboard: ${url}`] : []),
  ].join('\n')

  const html = [
    `<p>${escapeHtml(headline)}</p>`,
    ...(blocked ? [`<p>${escapeHtml(blocked)}</p>`] : []),
    `<p>${escapeHtml(windowLine)}</p>`,
    ...sections.map((s) => `<h3>${s.title}</h3><ul>${s.rows.length ? s.rows.map((r) => `<li>${escapeHtml(row(r))}</li>`).join('') : '<li>none</li>'}</ul>`),
    ...(url ? [`<p><a href="${escapeHtml(url)}">Open in the dashboard</a></p>`] : []),
  ].join('\n')

  return { subject, text, html }
}

/** The most scope values one summary email lists. A longer list is cut and ends with "and <M> more". */
export const SUMMARY_MAX_LINES = 50

export interface SummaryFacts {
  kind: 'breach' | 'recovery'
  ruleName: string
  metric: Metric
  window: TimeWindow
  threshold: number
  /** One entry per scope value: its text (like "actor bot-a") and its number. */
  items: { scope: string; value: number }[]
}

/** One email for the scope values of a '*' rule that were over the per-run email limit. */
export function summaryEmail(f: SummaryFacts): { subject: string; text: string; html: string } {
  const n = f.items.length
  const subject = f.kind === 'breach'
    ? `[AI Gateway] ${f.ruleName}: ${n} more passed the limit`
    : `[AI Gateway] Cleared: ${f.ruleName}: ${n} more cleared`
  const headline = f.kind === 'breach'
    ? `Rule "${f.ruleName}": ${n} more ${n === 1 ? 'scope' : 'scopes'} passed the limit of ${amount(f.metric, f.threshold)} per ${f.window}. They are listed here instead of one email each.`
    : `Rule "${f.ruleName}": ${n} more ${n === 1 ? 'scope' : 'scopes'} cleared. They are listed here instead of one email each.`
  const lines = f.items.slice(0, SUMMARY_MAX_LINES).map((i) => `${forReading(i.scope)}: ${amount(f.metric, i.value)}`)
  const more = n > SUMMARY_MAX_LINES ? `and ${n - SUMMARY_MAX_LINES} more` : null
  const text = [headline, '', ...lines.map((l) => `- ${l}`), ...(more ? [more] : [])].join('\n')
  const html = [
    `<p>${escapeHtml(headline)}</p>`,
    `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
    ...(more ? [`<p>${escapeHtml(more)}</p>`] : []),
  ].join('\n')
  return { subject, text, html }
}
