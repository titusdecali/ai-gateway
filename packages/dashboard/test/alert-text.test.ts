import { describe, expect, it } from 'vitest'
import { alertSentence, eventLogsQuery, limitText, parseEventScope, type SentenceInput } from '../src/alert-text'

const base: SentenceInput = {
  kind: 'alert', scopeType: 'actor', scopeValue: '*', metric: 'spend', window: 'day', threshold: 50,
  recipients: ['finance@example.com'], notifyOwner: false,
}

describe('alertSentence', () => {
  it('writes the example from the plan', () => {
    expect(alertSentence(base)).toBe('Email finance@example.com when any actor passes $50 in a day.')
  })

  it('says that a cap blocks calls when it is reached', () => {
    expect(alertSentence({ ...base, kind: 'cap', scopeType: 'namespace', scopeValue: 'billing', window: 'month', threshold: 200 }))
      .toBe('Block calls when namespace billing reaches $200 in a month, and email finance@example.com.')
  })

  it.each([
    ['all', null, 'the gateway'],
    ['namespace', '*', 'any namespace'],
    ['namespace', 'support.chat', 'namespace support.chat'],
    ['actor', '*', 'any actor'],
    ['actor', 'invoice-bot', 'actor invoice-bot'],
    ['owner', '*', 'any owner'],
    ['owner', 'u_42', 'owner u_42'],
    ['provider', '*', 'any provider'],
    ['provider', 'openrouter', 'provider openrouter'],
    ['model', '*', 'any model'],
    ['model', 'openai/gpt-5-mini', 'model openai/gpt-5-mini'],
    ['actor', '', 'an actor not named yet'],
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
    expect(alertSentence({ ...base, metric, threshold })).toBe(`Email finance@example.com when any actor passes ${amount} in a day.`)
  })

  it.each([
    ['hour', 'in an hour'],
    ['day', 'in a day'],
    ['month', 'in a month'],
  ] as const)('window %s reads "%s"', (window, text) => {
    expect(alertSentence({ ...base, window })).toBe(`Email finance@example.com when any actor passes $50 ${text}.`)
  })

  it('names every recipient, then the owner', () => {
    expect(alertSentence({ ...base, recipients: ['a@x.io', 'b@x.io'], notifyOwner: true }))
      .toBe("Email a@x.io, b@x.io and the agent's owner when any actor passes $50 in a day.")
    expect(alertSentence({ ...base, scopeType: 'owner', recipients: [], notifyOwner: true }))
      .toBe('Email the owner when any owner passes $50 in a day.')
    expect(alertSentence({ ...base, recipients: ['a@x.io', 'b@x.io', 'c@x.io', 'd@x.io'] }))
      .toBe('Email a@x.io, b@x.io and 2 others when any actor passes $50 in a day.')
    expect(alertSentence({ ...base, recipients: [] })).toBe('Email no one yet when any actor passes $50 in a day.')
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
