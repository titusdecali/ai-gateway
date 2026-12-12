import { describe, expect, it } from 'vitest'
import { alertSentence, eventLogsQuery, limitText, parseEventScope, ruleAutoName, usagePercent, usageText, type SentenceInput } from '../src/alert-text'

const base: SentenceInput = {
  kind: 'alert', scopeType: 'actor', scopeValue: '*', metric: 'spend', window: 'day', threshold: 50,
  recipients: ['finance@example.com'], notifyOwner: false,
}

describe('alertSentence', () => {
  it('writes the example from the plan', () => {
    expect(alertSentence(base)).toBe('Email finance@example.com when any caller passes $50 in a day.')
  })

  it('says that a cap blocks calls when it is reached', () => {
    expect(alertSentence({ ...base, kind: 'cap', scopeType: 'namespace', scopeValue: 'billing', window: 'month', threshold: 200 }))
      .toBe('Block calls when app billing reaches $200 in a month, and email finance@example.com.')
  })

  it.each([
    ['all', null, 'the gateway'],
    ['namespace', '*', 'any app'],
    ['namespace', 'support.chat', 'app support.chat'],
    ['actor', '*', 'any caller'],
    ['actor', 'invoice-bot', 'caller invoice-bot'],
    ['owner', '*', 'any owner'],
    ['owner', 'u_42', 'owner u_42'],
    ['provider', '*', 'any provider'],
    ['provider', 'openrouter', 'provider openrouter'],
    ['model', '*', 'any model'],
    ['model', 'openai/gpt-5-mini', 'model openai/gpt-5-mini'],
    ['actor', '', 'a caller not named yet'],
    ['model', null, 'a model not named yet'],
  ] as const)('scope %s %s reads "%s"', (scopeType, scopeValue, subject) => {
    expect(alertSentence({ ...base, scopeType, scopeValue })).toBe(`Email finance@example.com when ${subject} passes $50 in a day.`)
  })

  it.each([
    ['spend', 50, '$50'],
    ['spend', 12.5, '$12.50'],
    ['spend', 1250, '$1,250'],
    ['calls', 1000, '1,000 calls'],
    ['calls', 1, '1 call'],
    ['spend', null, 'an amount'],
    ['calls', null, 'a number of calls'],
  ] as const)('metric %s %s reads "%s"', (metric, threshold, amount) => {
    expect(alertSentence({ ...base, metric, threshold })).toBe(`Email finance@example.com when any caller passes ${amount} in a day.`)
  })

  it.each([
    ['hour', 'in an hour'],
    ['day', 'in a day'],
    ['month', 'in a month'],
  ] as const)('window %s reads "%s"', (window, text) => {
    expect(alertSentence({ ...base, window })).toBe(`Email finance@example.com when any caller passes $50 ${text}.`)
  })

  it('names every recipient, then the owner', () => {
    expect(alertSentence({ ...base, recipients: ['a@x.io', 'b@x.io'], notifyOwner: true }))
      .toBe("Email a@x.io, b@x.io and the automated app's owner when any caller passes $50 in a day.")
    expect(alertSentence({ ...base, scopeType: 'owner', recipients: [], notifyOwner: true }))
      .toBe('Email the owner when any owner passes $50 in a day.')
    expect(alertSentence({ ...base, recipients: ['a@x.io', 'b@x.io', 'c@x.io', 'd@x.io'] }))
      .toBe('Email a@x.io, b@x.io and 2 others when any caller passes $50 in a day.')
    expect(alertSentence({ ...base, recipients: [] })).toBe('Email no one yet when any caller passes $50 in a day.')
  })
})

describe('limitText and event scopes', () => {
  it('writes a limit for the table', () => {
    expect(limitText('spend', 50, 'day')).toBe('$50 a day')
    expect(limitText('calls', 2000, 'hour')).toBe('2,000 calls an hour')
  })

  it('reads an event scope', () => {
    expect(parseEventScope('actor invoice-bot')).toEqual({ type: 'actor', value: 'invoice-bot' })
    expect(parseEventScope('all usage')).toEqual({ type: 'all', value: null })
  })

  it('builds the Logs view the alert email links to', () => {
    const time = Date.UTC(2026, 10, 18, 14, 30)
    const e = { id: 'e1', time, ruleId: 'r1', kind: 'breach' as const, scope: 'namespace billing', value: 61, threshold: 50, emailed: true, emailError: null }
    expect(eventLogsQuery(e, 'day')).toEqual({ from: String(Date.UTC(2026, 10, 18)), to: String(time), namespace: 'billing' })
    expect(eventLogsQuery({ ...e, kind: 'unusual', scope: 'actor invoice-bot' }, null))
      .toEqual({ from: String(Date.UTC(2026, 10, 18, 13)), to: String(Date.UTC(2026, 10, 18, 14)), actor: 'invoice-bot' })
  })
})

describe('when email is off', () => {
  it('leaves the email out of the sentence', () => {
    expect(alertSentence({ ...base, kind: 'cap', scopeType: 'all', scopeValue: null }, undefined, true))
      .toBe('Block calls when the gateway reaches $50 in a day.')
    expect(alertSentence(base, undefined, true)).toBe('Show an alert on this page when any caller passes $50 in a day.')
  })
})

describe('ruleAutoName', () => {
  it('names a rule from what it watches and its limit', () => {
    expect(ruleAutoName({ scopeType: 'namespace', scopeValue: 'billing', metric: 'spend', window: 'month', threshold: 20 })).toBe('App billing $20 a month')
    expect(ruleAutoName({ scopeType: 'all', scopeValue: null, metric: 'spend', window: 'day', threshold: null })).toBe('The gateway')
  })
})

describe('usageText', () => {
  it('reads the spend so far against the limit', () => {
    expect(usageText({ metric: 'spend', threshold: 0.75, window: 'day', current: 0.41 })).toBe('$0.41 of $0.75 today')
    expect(usageText({ metric: 'calls', threshold: 1000, window: 'hour', current: 412 })).toBe('412 of 1,000 calls this hour')
  })
  it('has nothing to say for a rule with no single figure', () => {
    expect(usageText({ metric: 'spend', threshold: 5, window: 'day', current: null })).toBeNull()
    expect(usageText({ metric: 'spend', threshold: 5, window: 'day' })).toBeNull()
    expect(usagePercent({ threshold: 0.75, current: 0.6 })).toBeCloseTo(80)
    expect(usagePercent({ threshold: 5, current: null })).toBeNull()
  })
})
