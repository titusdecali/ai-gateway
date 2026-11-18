import type { Metric, ScopeType, TimeWindow } from '../spend'

export interface AlertFacts {
  kind: 'breach' | 'recovery'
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

function link(a: AlertFacts, publicUrl: string | null): string | null {
  if (!publicUrl) return null
  let base = publicUrl
  while (base.endsWith('/')) base = base.slice(0, -1)
  const scope = a.scopeType === 'all' || a.scopeValue === null ? '' : `&${a.scopeType}=${encodeURIComponent(a.scopeValue)}`
  return `${base}/admin/logs?from=${a.windowStart}&to=${a.now}${scope}`
}

export function alertEmail(a: AlertFacts, publicUrl: string | null): { subject: string; text: string; html: string } {
  const scope = scopeText(a.scopeType, a.scopeValue)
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
    { title: 'Top namespaces', rows: a.topNamespaces },
    { title: 'Top actors', rows: a.topActors },
  ]
  const url = link(a, publicUrl)
  const since = new Date(a.windowStart).toISOString()
  const windowLine = a.windowEnded
    ? `Window: the ${a.window} (UTC) from ${since} to ${new Date(a.now).toISOString()}.`
    : `Window: this ${a.window} (UTC), since ${since}.`

  const text = [
    headline,
    windowLine,
    ...sections.flatMap((s) => ['', `${s.title}:`, ...(s.rows.length ? s.rows.map((r) => `- ${row(r)}`) : ['- none'])]),
    ...(url ? ['', `Open in the dashboard: ${url}`] : []),
  ].join('\n')

  const html = [
    `<p>${escapeHtml(headline)}</p>`,
    `<p>${escapeHtml(windowLine)}</p>`,
    ...sections.map((s) => `<h3>${s.title}</h3><ul>${s.rows.length ? s.rows.map((r) => `<li>${escapeHtml(row(r))}</li>`).join('') : '<li>none</li>'}</ul>`),
    ...(url ? [`<p><a href="${escapeHtml(url)}">Open in the dashboard</a></p>`] : []),
  ].join('\n')

  return { subject, text, html }
}
