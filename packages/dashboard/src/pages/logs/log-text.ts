// Words for one call on the Logs screen: the sentence at the top of the detail panel, the status
// mark of a table row, and the times. Kept apart from the components so they can be tested.

import type { CallAttempt } from '../../api'

/** What an error code means, in a few words. The code itself is in the fields list. */
const ERROR_TEXT: Record<string, string> = {
  budget_exceeded: 'a spend cap was reached',
  rule_blocked: 'a rule blocked it',
  provider_error: 'every model it tried failed',
  no_model_available: 'no model could take it',
  model_not_allowed: 'the token may not use that model',
  token_scope_denied: 'the token may not use that namespace',
  namespace_not_registered: 'the namespace does not exist',
}

const answered = (a: CallAttempt) => a.status === 200 && !a.error

export interface CallFacts {
  status: string
  model: string | null
  error_code: string | null
  attempts: CallAttempt[]
}

/** One sentence: what happened on this call. */
export function callSummary(c: CallFacts): string {
  const failed = c.attempts.filter((a) => !answered(a)).length
  const after = failed > 0 ? ` after ${failed === 1 ? '1 failed attempt' : `${failed} failed attempts`}` : ''
  const reason = c.error_code ? ERROR_TEXT[c.error_code] ?? c.error_code : null
  if (c.status === 'ok') return `Answered by ${c.model ?? 'a model'}${after}.`
  if (c.status === 'aborted') return `Aborted: the caller left before the answer ended${c.model ? ` (${c.model})` : ''}.`
  if (c.status === 'rejected') return `Rejected before any model was asked: ${reason ?? 'the gateway refused it'}.`
  if (c.status === 'failed') {
    if (c.error_code === 'provider_error' && c.attempts.length > 0) return `Failed: ${c.attempts.length === 1 ? 'the one model it tried failed' : `all ${c.attempts.length} models it tried failed`}.`
    return `Failed: ${reason ?? 'the gateway could not finish it'}.`
  }
  return c.status
}

/** The one status mark of a table row. A plain answered call has none. */
export function statusMark(r: { status: string; rule_hits: unknown[] | null; attempt_count: number }): { text: string; tone: 'neg' | 'warn' | 'neutral' | 'none' } {
  if (r.status === 'failed') return { text: 'failed', tone: 'neg' }
  if (r.status === 'rejected') return { text: 'rejected', tone: 'warn' }
  if (r.status === 'aborted') return { text: 'aborted', tone: 'neutral' }
  if (r.rule_hits && r.rule_hits.length > 0) return { text: 'flagged', tone: 'warn' }
  if (r.attempt_count > 1) return { text: 'fallback', tone: 'neutral' }
  return { text: 'ok', tone: 'none' }
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()

/** A row's time: "14:52:07" today, "18 Nov 14:52:07" on another day. */
export function logTime(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return sameDay(ms, now) ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`
}

/** The panel's title time: "18 Nov 2026, 14:52:07". */
export function longTime(ms: number): string {
  const d = new Date(ms)
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
}
