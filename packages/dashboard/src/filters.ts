// The shared filter state of Overview and Logs, kept in the URL query so a link opens the same view.
// The query names are the ones the gateway's report API reads (packages/gateway/src/admin/reports.ts):
// from, to, namespace, namespace_exact, actor, owner, provider, model, tier, status, flagged, q.
// Two names are the dashboard's own and are never sent to the API:
// - range: a preset (today, 7d, 30d, month). Its from is worked out when the page loads, so a saved
//   link to "last 7 days" still means the last 7 days tomorrow.
// - call: the log row open in the Logs detail panel.
// An alert email links with from and to in milliseconds and one scope name, for example
// /admin/logs?from=1763463600000&to=1763467200000&actor=invoice-reader. That reads as a custom range.

import { API_BASE } from './api'
import { dateTag, t } from './i18n'

export const PRESETS = ['today', '7d', '30d', 'month'] as const
export type Preset = (typeof PRESETS)[number]
export const STATUSES = ['ok', 'rejected', 'failed', 'aborted'] as const

/** The filters a page can set. A missing field is not filtered. */
export interface Filters {
  /** A preset, or 'custom' when from and to are set by hand or by a link. */
  range: Preset | 'custom'
  from?: number
  to?: number
  namespace?: string
  namespaceExact?: string
  actor?: string
  owner?: string
  provider?: string
  model?: string
  tier?: string
  status?: string
  flagged: boolean
  q?: string
}

/** The default range when the URL names none. The overview's question is about a month of spend. */
export const DEFAULT_PRESET: Preset = '30d'

/** The text fields, with their query names. */
const TEXT_FIELDS = [
  ['namespace', 'namespace'], ['namespaceExact', 'namespace_exact'], ['actor', 'actor'], ['owner', 'owner'],
  ['provider', 'provider'], ['model', 'model'], ['tier', 'tier'], ['status', 'status'], ['q', 'q'],
] as const

type QueryValue = string | null | undefined | (string | null)[]

function first(v: QueryValue): string | undefined {
  const s = Array.isArray(v) ? v[0] : v
  return s === null || s === undefined || s === '' ? undefined : s
}

function time(v: QueryValue): number | undefined {
  const s = first(v)
  return s !== undefined && /^\d{1,16}$/.test(s) ? Number(s) : undefined
}

/** Reads the filters from a route query. Unknown or broken values are dropped. */
export function fromQuery(query: Record<string, QueryValue>): Filters {
  const f: Filters = { range: DEFAULT_PRESET, flagged: first(query.flagged) === '1' }
  for (const [key, name] of TEXT_FIELDS) {
    const v = first(query[name])
    if (v !== undefined) f[key] = v
  }
  if (f.status !== undefined && !(STATUSES as readonly string[]).includes(f.status)) delete f.status
  const from = time(query.from)
  const to = time(query.to)
  const preset = first(query.range)
  if (from !== undefined) {
    f.range = 'custom'
    f.from = from
    if (to !== undefined && to > from) f.to = to
  } else if (preset && (PRESETS as readonly string[]).includes(preset)) {
    f.range = preset as Preset
  }
  return f
}

/** The route query for these filters. A default value is left out, so a plain link stays short. */
export function toQuery(f: Filters): Record<string, string> {
  const q: Record<string, string> = {}
  if (f.range === 'custom') {
    if (f.from !== undefined) q.from = String(f.from)
    if (f.to !== undefined) q.to = String(f.to)
  } else if (f.range !== DEFAULT_PRESET) {
    q.range = f.range
  }
  for (const [key, name] of TEXT_FIELDS) {
    const v = f[key]
    if (v !== undefined && v !== '') q[name] = v
  }
  if (f.flagged) q.flagged = '1'
  return q
}

/** Start of the local day that holds `now`. */
function dayStart(now: number): number {
  const d = new Date(now)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

const DAY_MS = 86_400_000

/** The time span a preset covers, in local time. `to` is left open: the gateway uses its own clock. */
export function presetSpan(p: Preset, now: number): { from: number } {
  if (p === 'today') return { from: dayStart(now) }
  if (p === '7d') return { from: dayStart(now) - 6 * DAY_MS }
  if (p === '30d') return { from: dayStart(now) - 29 * DAY_MS }
  const d = new Date(now)
  return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime() }
}

/** The query the report API reads. `logsOnly` adds the two Logs fields (flagged and the search). */
export function apiQuery(f: Filters, now: number, opts: { logsOnly?: boolean } = {}): Record<string, string> {
  const q: Record<string, string> = {}
  if (f.range === 'custom' && f.from !== undefined) {
    q.from = String(f.from)
    if (f.to !== undefined) q.to = String(f.to)
  } else {
    q.from = String(presetSpan(f.range === 'custom' ? DEFAULT_PRESET : f.range, now).from)
  }
  for (const [key, name] of TEXT_FIELDS) {
    if (key === 'q' && !opts.logsOnly) continue
    const v = f[key]
    if (v !== undefined && v !== '') q[name] = v
  }
  if (opts.logsOnly && f.flagged) q.flagged = '1'
  return q
}

/** The CSV download link for the filters as they are now: the same rows the Logs table shows. */
export function csvHref(f: Filters, now: number): string {
  const params = new URLSearchParams(apiQuery(f, now, { logsOnly: true }))
  return `${API_BASE}/logs.csv?${params.toString()}`
}

/** The English labels are the lookup keys: they are translated where they are read (t runs per call). */
const PRESET_LABEL: Record<Preset, string> = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', month: 'This month' }

export function presetLabel(p: Preset): string {
  return t(PRESET_LABEL[p])
}

function dayText(ms: number): string {
  return new Date(ms).toLocaleDateString(dateTag(), { day: 'numeric', month: 'short' })
}

function clockText(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

/** The range in words: "Last 30 days", "12 Nov 09:00 to 10:00", "3 Nov to 9 Nov". */
export function rangeText(f: Filters): string {
  if (f.range !== 'custom') return presetLabel(f.range)
  if (f.from === undefined) return presetLabel(DEFAULT_PRESET)
  const from = f.from
  if (f.to === undefined) return t('Since {day} {time}', { day: dayText(from), time: clockText(from) })
  const to = f.to
  const wholeDays = from === dayStart(from) && to === dayStart(to)
  if (wholeDays) {
    const last = to - DAY_MS
    return last === from ? dayText(from) : t('{from} to {to}', { from: dayText(from), to: dayText(last) })
  }
  if (dayStart(from) === dayStart(to - 1)) return t('{day} {from} to {to}', { day: dayText(from), from: clockText(from), to: clockText(to) })
  return t('{from} to {to}', { from: `${dayText(from)} ${clockText(from)}`, to: `${dayText(to)} ${clockText(to)}` })
}

/** True when any filter other than the range is set. */
export function hasScope(f: Filters): boolean {
  return TEXT_FIELDS.some(([key]) => key !== 'q' && f[key] !== undefined) || f.flagged || f.q !== undefined
}

/** A local date "2026-11-18" as an input of type date shows it, and back. */
export function dateInputValue(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` // taste-skill-ignore: a date for the date input, not a counter
}

export function dateInputMs(value: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return undefined
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()
}
