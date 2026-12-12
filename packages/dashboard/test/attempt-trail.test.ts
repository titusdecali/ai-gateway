import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { CallAttempt } from '../src/api'
import GwAttemptTrail from '../src/components/GwAttemptTrail.vue'
import { callSummary, statusMark } from '../src/pages/logs/log-text'

const SONNET = 'anthropic/claude-sonnet-4-5'
const GPT = 'openai/gpt-4.1'
const MINI = 'openai/gpt-4.1-mini'

const success: CallAttempt[] = [{ model: SONNET, provider: 'anthropic', status: 200 }]
const fallback: CallAttempt[] = [
  { model: SONNET, provider: 'anthropic', status: 529, error: 'overloaded_error: Overloaded' },
  { model: GPT, provider: 'openai', status: 200 },
]
const threeFailures: CallAttempt[] = [
  { model: SONNET, provider: 'anthropic', status: 529, error: 'overloaded_error: Overloaded' },
  { model: GPT, provider: 'openai', status: 500, error: 'server_error' },
  { model: MINI, provider: 'openai', status: 0, error: 'no answer within 30 s', mayHaveBilled: true },
]

function trail(attempts: CallAttempt[], compact = false) {
  const w = mount(GwAttemptTrail, { props: { attempts, compact } })
  return w.findAll('li').map((li) => ({
    result: li.classes().includes('ok') ? 'answered' : 'failed',
    model: li.find('.model').text(),
    status: li.find('.status').exists() ? li.find('.status').text() : null,
    spoken: li.find('.visually-hidden').text(),
  }))
}

describe('the attempt trail', () => {
  it('draws one success as one filled step', () => {
    expect(trail(success)).toEqual([{ result: 'answered', model: SONNET, status: null, spoken: `${SONNET} answered` }])
    expect(callSummary({ status: 'ok', model: SONNET, error_code: null, attempts: success })).toBe(`Answered by ${SONNET}.`)
  })

  it('draws a fallback as a failed step with a plain cause, then the answer', () => {
    expect(trail(fallback).map((s) => [s.result, s.model, s.status])).toEqual([['failed', SONNET, 'no answer from the provider'], ['answered', GPT, null]])
    expect(callSummary({ status: 'ok', model: GPT, error_code: null, attempts: fallback })).toBe(`Answered by ${GPT} after 1 failed try.`)
    expect(statusMark({ status: 'ok', rule_hits: null, attempt_count: 2 }).text).toBe('backup')
    // A call that went through gets no mark at all, so no untranslated "ok" reaches the page.
    expect(statusMark({ status: 'ok', rule_hits: null, attempt_count: 1 })).toEqual({ text: '', tone: 'none' })
  })

  it('draws three failures, with a plain cause for the common codes and "no answer" for one that got none', () => {
    const steps = trail(threeFailures)
    expect(steps.map((s) => [s.result, s.status])).toEqual([['failed', 'no answer from the provider'], ['failed', 'no answer from the provider'], ['failed', 'no answer']])
    expect(steps[2]!.spoken).toBe(`${MINI} failed, no answer: no answer within 30 s`)
    expect(callSummary({ status: 'failed', model: MINI, error_code: 'provider_error', attempts: threeFailures })).toBe('All 3 models it tried failed.')
    expect(statusMark({ status: 'failed', rule_hits: null, attempt_count: 3 })).toEqual({ text: 'failed', tone: 'neg' })
  })

  it('gives the common HTTP codes a plain cause', () => {
    const codes: [number, string][] = [[429, 'too busy'], [401, 'key rejected'], [403, 'key rejected'], [500, 'no answer from the provider']]
    for (const [status, text] of codes) {
      const steps = trail([{ model: SONNET, provider: 'anthropic', status }])
      expect(steps[0]!.status).toBe(text)
    }
  })

  it('drops the provider part in compact mode and keeps the full name in the spoken text', () => {
    const steps = trail(fallback, true)
    expect(steps.map((s) => s.model)).toEqual(['claude-sonnet-4-5', 'gpt-4.1'])
    expect(steps[1]!.spoken).toBe(`${GPT} answered`)
  })

  it('says when no provider was called', () => {
    expect(mount(GwAttemptTrail, { props: { attempts: [] } }).text()).toBe('No provider was called.')
    expect(callSummary({ status: 'rejected', model: null, error_code: 'budget_exceeded', attempts: [] }))
      .toBe('This call was blocked before it reached a model, because a spending limit was reached.')
  })
})
