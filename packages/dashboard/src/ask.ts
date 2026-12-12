import { reactive } from 'vue'
import { api, ApiError, type AskAnswer, type AskChart, type InsightsSettings } from './api'
import { count, money, shortDate } from './format'
import { locale, t } from './i18n'
import { shownError } from './reports'
import { session } from './session'

// The Ask drawer's state (components/GwAsk.vue). It lives here, outside any page, so the conversation
// stays while the dashboard is open: closing and opening the drawer keeps it, "New chat" clears it,
// and signing out clears it. Nothing is kept in storage.
//
// A question goes to POST /insights/ask with the recent chat. The gateway makes two model calls (a
// plan, then the answer) and returns short text and at most one chart. The text is drawn as plain
// lines and bullets by GwAsk, never as HTML. The chart is checked again here before it is drawn.

/** The gateway reads at most this many characters of one message (insights.ts MAX_MESSAGE_CHARS). */
export const MAX_QUESTION = 2000
/** The gateway takes at most this many messages (insights.ts MAX_CHAT_MESSAGES). */
export const MAX_MESSAGES = 12
/** Chart limits, the same as the gateway's (insights.ts MAX_CHART_LABELS, MAX_CHART_SERIES). */
const MAX_LABELS = 31
const MAX_SERIES = 3
const MAX_TEXT = 120

export interface AskTurn {
  role: 'user' | 'assistant'
  content: string
  chart?: AskChart | null
  model?: string
  costUsd?: number
  range?: { from: string; to: string }
}

export const askState = reactive({
  open: false,
  turns: [] as AskTurn[],
  draft: '',
  busy: null as 'ask' | 'turn-on' | null,
  error: null as ApiError | null,
  settings: null as InsightsSettings | null,
})

/** Insights routes are for viewers and admins. Engineers have no Ask. */
export const canAsk = (): boolean => {
  const role = session.state?.user?.role
  return role === 'admin' || role === 'viewer'
}

/** Bumped by "New chat", so an answer that arrives after it is not added to the new chat. */
let generation = 0
/** The control that opened the drawer. Focus goes back to it on close. */
let opener: HTMLElement | null = null

export function openAsk(): void {
  if (!canAsk() || askState.open) return
  opener = typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)
  askState.open = true
  if (!askState.settings) void loadSettings()
}

/** Closes the drawer and returns the control to focus: the opener, or `fallback` when it is gone (it was in a closed panel). */
export function closeAsk(fallback: HTMLElement | null = null): HTMLElement | null {
  askState.open = false
  const back = opener?.isConnected ? opener : fallback
  opener = null
  return back
}

export function newChat(): void {
  generation += 1
  askState.turns = []
  askState.draft = ''
  askState.error = null
  askState.busy = null
}

/** For sign-out: the next person starts with nothing. */
export function resetAsk(): void {
  newChat()
  askState.open = false
  askState.settings = null
}

/**
 * The Overview report's "Ask a follow-up": adds the report to the conversation as an answer, so the
 * next question can refer to it, then opens the drawer.
 */
export function askFollowUp(report: { label: string; text: string; model: string; costUsd: number }): void {
  askState.turns.push({ role: 'user', content: report.label }, { role: 'assistant', content: report.text, model: report.model, costUsd: report.costUsd })
  openAsk()
}

export async function loadSettings(): Promise<void> {
  try {
    askState.settings = await api<InsightsSettings>('/insights')
  } catch (e) {
    askState.error = shownError(e)
  }
}

/** The messages sent with a question: the newest ones, each cut to the gateway's limit, starting with a question. */
export function history(turns: readonly AskTurn[]): { role: 'user' | 'assistant'; content: string }[] {
  const out = turns.filter((x) => x.content.trim() !== '').map((x) => ({ role: x.role, content: x.content.slice(0, MAX_QUESTION) })).slice(-MAX_MESSAGES)
  // A window that starts on an answer would break the user/assistant order some providers require.
  while (out[0]?.role === 'assistant') out.shift()
  return out
}

export async function send(text: string): Promise<void> {
  const content = text.trim().slice(0, MAX_QUESTION)
  if (!content || askState.busy) return
  const gen = generation
  askState.turns.push({ role: 'user', content })
  askState.draft = ''
  askState.busy = 'ask'
  askState.error = null
  try {
    const a = await api<AskAnswer>('/insights/ask', { method: 'POST', body: { messages: history(askState.turns), language: locale.value } })
    if (gen !== generation) return
    askState.turns.push({ role: 'assistant', content: String(a.text ?? ''), chart: safeChart(a.chart), model: a.model, costUsd: a.costUsd, range: a.range })
  } catch (e) {
    if (gen !== generation) return
    askState.error = shownError(e)
    // The question goes back in the box, so it can be sent again.
    const last = askState.turns.pop()
    if (last) askState.draft = last.content
    // Turned off meanwhile: read the setting again, so the drawer shows the off state.
    if (e instanceof ApiError && e.status === 403) void loadSettings()
  } finally {
    if (gen === generation) askState.busy = null
  }
}

/** Turns reports and Ask on for the whole gateway (the Settings switch), then sends the question in the box. */
export async function turnOnAndAsk(): Promise<void> {
  if (!askState.settings || askState.busy) return
  askState.busy = 'turn-on'
  askState.error = null
  const next = { enabled: true, model: askState.settings.model }
  try {
    await api('/insights', { method: 'PUT', body: next })
    askState.settings = next
  } catch (e) {
    askState.error = shownError(e)
    return
  } finally {
    askState.busy = null
  }
  if (askState.draft.trim()) await send(askState.draft)
}

/** Drops characters that could be read as markup. charts.ts writes a line chart's tooltip as HTML. */
const plain = (v: unknown): string => String(v).replace(/[<>&"'`]/g, '').trim().slice(0, MAX_TEXT)

/** The chart, checked and clamped again, or null. The gateway already did this; a page never trusts it blindly. */
export function safeChart(raw: unknown): AskChart | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Record<string, unknown>
  if (c.type !== 'bar' && c.type !== 'line' && c.type !== 'table') return null
  if (c.unit !== 'usd' && c.unit !== 'calls' && c.unit !== 'percent') return null
  if (typeof c.title !== 'string' || !Array.isArray(c.labels) || !Array.isArray(c.series)) return null
  const labels = c.labels.slice(0, MAX_LABELS)
  if (labels.length === 0 || labels.some((l) => typeof l !== 'string')) return null
  const series: AskChart['series'] = []
  for (const s of c.series.slice(0, MAX_SERIES)) {
    if (!s || typeof s !== 'object') return null
    const { name, values } = s as { name?: unknown; values?: unknown }
    if (typeof name !== 'string' || !Array.isArray(values) || values.length < labels.length) return null
    const kept = values.slice(0, labels.length)
    if (kept.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null
    series.push({ name: plain(name), values: kept as number[] })
  }
  if (series.length === 0) return null
  return { type: c.type, unit: c.unit, title: plain(c.title), labels: labels.map(plain), series }
}

/** One figure of a chart, in the chart's unit. */
export function chartValue(unit: AskChart['unit'], v: number): string {
  if (unit === 'usd') return money(v)
  if (unit === 'calls') return count(v)
  return `${Number(v.toFixed(1))}%`
}

/** "12 Nov to 11 Dec", or one day. The gateway sends whole UTC days. */
export function rangeText(range: { from: string; to: string }): string {
  const from = shortDate(Date.parse(`${range.from}T00:00:00Z`), { utc: true })
  const to = shortDate(Date.parse(`${range.to}T00:00:00Z`), { utc: true })
  return range.from === range.to ? from : t('{from} to {to}', { from, to })
}

/** Examples in the empty drawer. English keys; each is shown through t(). */
export const EXAMPLES = ['What did we spend this week, by app?', 'Which model failed most in the last 30 days?', 'Who spent the most yesterday?']
