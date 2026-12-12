// Words for one call on the Logs screen: the sentence at the top of the detail panel, the status
// mark of a table row, and the times. Kept apart from the components so they can be tested.

import type { CallAttempt } from '../../api'
import { dateTag, t } from '../../i18n'

/** What an error code means, in a few words. The code itself is in the fields list. */
const ERROR_TEXT: Record<string, string> = {
  budget_exceeded: 'a spending limit was reached',
  rule_blocked: 'a rule blocked it',
  provider_error: 'every model it tried failed',
  no_model_available: 'no model could take it',
  model_not_allowed: 'the access key may not use that model',
  token_scope_denied: 'the access key may not use that app',
  namespace_not_registered: 'the app does not exist',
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
  const reason = c.error_code ? t(ERROR_TEXT[c.error_code] ?? c.error_code) : null
  if (c.status === 'ok') {
    const model = c.model ?? t('a model')
    if (failed === 0) return t('Answered by {model}.', { model })
    return failed === 1 ? t('Answered by {model} after 1 failed try.', { model }) : t('Answered by {model} after {n} failed tries.', { model, n: failed })
  }
  if (c.status === 'aborted') return c.model ? t('{model} was still answering when the caller left.', { model: c.model }) : t('The caller left before the answer ended.')
  if (c.status === 'rejected') return t('This call was blocked before it reached a model, because {reason}.', { reason: reason ?? t('the gateway refused it') })
  if (c.status === 'failed') {
    if (c.error_code === 'provider_error' && c.attempts.length > 0) return c.attempts.length === 1 ? t('The one model it tried failed.') : t('All {n} models it tried failed.', { n: c.attempts.length })
    return t('This call failed because {reason}.', { reason: reason ?? t('the gateway could not finish it') })
  }
  return c.status
}

/**
 * The one status mark of a table row. A plain answered call has none: its text is empty and no pill is drawn.
 * A blocked row names why, so a person does not need to open it to tell a spending limit from a rule.
 */
export function statusMark(r: { status: string; rule_hits: unknown[] | null; attempt_count: number; error_code?: string | null }): { text: string; tone: 'neg' | 'warn' | 'neutral' | 'none' } {
  if (r.status === 'failed') return { text: t('failed'), tone: 'neg' }
  if (r.status === 'rejected') {
    if (r.error_code === 'budget_exceeded') return { text: t('blocked: spending limit'), tone: 'warn' }
    if (r.error_code === 'rule_blocked') return { text: t('blocked: rule'), tone: 'warn' }
    return { text: t('blocked'), tone: 'warn' }
  }
  if (r.status === 'aborted') return { text: t('aborted'), tone: 'neutral' }
  if (r.rule_hits && r.rule_hits.length > 0) return { text: t('flagged'), tone: 'warn' }
  if (r.attempt_count > 1) return { text: t('backup'), tone: 'neutral' }
  return { text: '', tone: 'none' }
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()

/** A row's time: "14:52:07" today, "18 Nov 14:52:07" on another day. */
export function logTime(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return sameDay(ms, now) ? time : `${d.toLocaleDateString(dateTag(), { day: 'numeric', month: 'short' })} ${time}`
}

/** The panel's title time: "18 Nov 2026, 14:52:07". */
export function longTime(ms: number): string {
  const d = new Date(ms)
  return t('{date}, {time}', {
    date: d.toLocaleDateString(dateTag(), { day: 'numeric', month: 'short', year: 'numeric' }),
    time: d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
  })
}
