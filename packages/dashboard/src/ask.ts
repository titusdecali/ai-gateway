import { reactive } from 'vue'
import { api, ApiError, type AskAnswer, type AskChart, type AskPlan, type InsightsSettings, type ReportAnswer } from './api'
import { count, money, shortDate, shortTime } from './format'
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
// The Overview's "Generate report" writes its report into the same conversation (askReport), so
// questions about the report are asked below it.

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
  /** What the numbers cover, for the foot line. Reports have none. */
  plan?: AskPlan
}

export const askState = reactive({
  open: false,
  turns: [] as AskTurn[],
  draft: '',
  busy: null as 'ask' | 'report' | 'turn-on' | null,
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
/** A report asked for while Ask was off. An admin's "Turn on and ask" writes it. */
interface ReportRequest { filter: Record<string, string>; label: string }
let pendingReport: ReportRequest | null = null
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
  pendingReport = null
}

/** For sign-out: the next person starts with nothing. */
export function resetAsk(): void {
  newChat()
  askState.open = false
  askState.settings = null
}

let settingsLoad: Promise<void> | null = null
/** Reads whether Ask is on. Calls made while one read runs share it. */
export function loadSettings(): Promise<void> {
  settingsLoad ??= (async () => {
    try {
      askState.settings = await api<InsightsSettings>('/insights')
    } catch (e) {
      askState.error = shownError(e)
    } finally {
      settingsLoad = null
    }
  })()
  return settingsLoad
}

/**
 * The error as the drawer shows it. A reached spending limit is written in the page language with
 * its reset time, read from the gateway's message (insights.ts checkCaps puts it there as ISO time).
 */
export function askError(e: unknown): ApiError {
  if (!(e instanceof ApiError) || e.code !== 'budget_exceeded') return shownError(e)
  const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/.exec(e.message)?.[0]
  if (!iso) return e
  const reset = shortTime(Date.parse(iso))
  const message = e.message.includes('the whole gateway')
    ? t('The spending limit for the whole gateway is reached, so Ask is paused until {reset}.', { reset })
    : t('A spending limit that covers Ask is reached, so Ask is paused until {reset}.', { reset })
  return new ApiError(e.status, e.code, message, t('An admin can raise the limit on the Alerts and limits page.'))
}

/**
 * One question and its answer: the question is shown at once, the answer is added when it comes.
 * A failed one is taken back off the conversation and `onFail` runs. "New chat" meanwhile drops it.
 */
async function exchange(question: string, busy: 'ask' | 'report', call: () => Promise<AskTurn>, onFail: (e: unknown) => void): Promise<void> {
  const gen = generation
  askState.turns.push({ role: 'user', content: question })
  askState.busy = busy
  askState.error = null
  try {
    const answer = await call()
    if (gen !== generation) return
    askState.turns.push(answer)
  } catch (e) {
    if (gen !== generation) return
    askState.error = askError(e)
    askState.turns.pop()
    onFail(e)
    // Turned off meanwhile: read the setting again, so the drawer shows the off state.
    if (e instanceof ApiError && e.status === 403) void loadSettings()
  } finally {
    if (gen === generation) askState.busy = null
  }
}

function writeReport(r: ReportRequest): Promise<void> {
  return exchange(r.label, 'report', async () => {
    // The report keeps its full length: it comes from POST /insights/report, not from the short Ask answer.
    const a = await api<ReportAnswer>('/insights/report', { method: 'POST', body: { filter: r.filter, language: locale.value } })
    return { role: 'assistant', content: String(a.text ?? ''), model: a.model, costUsd: a.costUsd, range: a.range }
  }, (e) => {
    // Off meanwhile: an admin's "Turn on and ask" writes it.
    if (e instanceof ApiError && e.status === 403) pendingReport = r
  })
}

/**
 * The Overview's "Generate report": opens the drawer and writes a report on the page's filter into
 * the conversation, so questions about it go below it. With Ask off, the drawer shows the off state
 * and an admin's "Turn on and ask" writes the report.
 */
export async function askReport(filter: Record<string, string>, label: string): Promise<void> {
  if (!canAsk()) return
  openAsk()
  if (askState.busy) return
  if (!askState.settings) await loadSettings()
  if (!askState.settings) return
  if (!askState.settings.enabled) {
    pendingReport = { filter, label }
    return
  }
  await writeReport({ filter, label })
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
  askState.draft = ''
  await exchange(content, 'ask', async () => {
    const a = await api<AskAnswer>('/insights/ask', { method: 'POST', body: { messages: history([...askState.turns]), language: locale.value } })
    return { role: 'assistant', content: String(a.text ?? ''), chart: safeChart(a.chart), model: a.model, costUsd: a.costUsd, range: a.range, plan: a.plan }
  }, () => {
    // The question goes back in the box, so it can be sent again.
    askState.draft = content
  })
}

/** Turns reports and Ask on for the whole gateway (the Settings switch), then writes the waiting report or sends the question in the box. */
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
  const report = pendingReport
  pendingReport = null
  if (report) await writeReport(report)
  else if (askState.draft.trim()) await send(askState.draft)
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

/** A cost far below a cent reads like a typo as a number ($0.000048). */
const HALF_CENT = 0.005
export function costText(usd: number | undefined): string {
  if (usd === 0) return t('free')
  if (usd !== undefined && usd > 0 && usd < HALF_CENT) return t('less than a cent')
  return money(usd)
}

/** The plan's filter for the foot line: "app billing", "caller Mira Okafor". English keys; each is shown through t(). */
const FILTER_WORDS = { app: 'app {name}', caller: 'caller {name}', owner: 'owner {name}', model: 'model {name}', provider: 'provider {name}' } as const

/** The foot line's second part: "12 Nov to 11 Dec · app billing · caller Ada". */
export function coverText(turn: Pick<AskTurn, 'range' | 'plan'>): string {
  const parts = turn.range ? [rangeText(turn.range)] : []
  const filter = turn.plan?.filter ?? {}
  for (const kind of Object.keys(FILTER_WORDS) as (keyof typeof FILTER_WORDS)[]) {
    const name = filter[kind]
    if (name) parts.push(t(FILTER_WORDS[kind], { name }))
  }
  return parts.join(' · ')
}

/** "12 Nov to 11 Dec", or one day. The gateway sends whole UTC days. */
export function rangeText(range: { from: string; to: string }): string {
  const from = shortDate(Date.parse(`${range.from}T00:00:00Z`), { utc: true })
  const to = shortDate(Date.parse(`${range.to}T00:00:00Z`), { utc: true })
  return range.from === range.to ? from : t('{from} to {to}', { from, to })
}

/** Examples in the empty drawer. English keys; each is shown through t(). */
export const EXAMPLES = ['What did we spend this week, by app?', 'Which model failed most in the last 30 days?', 'Who spent the most yesterday?']
