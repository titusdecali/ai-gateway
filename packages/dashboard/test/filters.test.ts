import { describe, expect, it } from 'vitest'
import { apiQuery, csvHref, fromQuery, presetSpan, rangeText, toQuery } from '../src/filters'
import { matchedCalls, type Overview } from '../src/reports'

// 2026-11-18 15:30 local time.
const NOW = new Date(2026, 10, 18, 15, 30).getTime()
const localDay = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime()

describe('filter state and the URL', () => {
  it('reads an alert email link as a custom range with its scope', () => {
    const from = 1763463600000
    const to = 1763467200000
    const f = fromQuery({ from: String(from), to: String(to), actor: 'invoice-reader' })
    expect(f).toEqual({ range: 'custom', from, to, actor: 'invoice-reader', flagged: false })
    // The API gets the same from, to and actor, so the view matches the email's numbers.
    expect(apiQuery(f, NOW)).toEqual({ from: String(from), to: String(to), actor: 'invoice-reader' })
    // Writing it back gives the same link.
    expect(toQuery(f)).toEqual({ from: String(from), to: String(to), actor: 'invoice-reader' })
  })

  it('keeps namespace_exact apart from the namespace prefix', () => {
    const f = fromQuery({ namespace_exact: 'support', range: '7d' })
    expect(f.namespaceExact).toBe('support')
    expect(f.namespace).toBeUndefined()
    expect(toQuery(f)).toEqual({ range: '7d', namespace_exact: 'support' })
    expect(apiQuery(f, NOW).namespace_exact).toBe('support')
  })

  it('round-trips every field, and leaves the default range out of the URL', () => {
    const q = { namespace: 'billing', actor: 'u1', owner: 'u2', provider: 'openai', model: 'openai/gpt-4.1', tier: 'cheapest', status: 'failed', flagged: '1', q: 'inv-2026' }
    expect(toQuery(fromQuery(q))).toEqual(q)
    expect(toQuery(fromQuery({ range: '30d' }))).toEqual({})
  })

  it('drops values the API would refuse', () => {
    const f = fromQuery({ status: 'pending', from: 'yesterday', range: 'forever', flagged: 'yes' })
    expect(f.status).toBeUndefined()
    expect(f.range).toBe('30d')
    expect(f.flagged).toBe(false)
  })

  it('works out a preset from the local day when the page loads', () => {
    expect(presetSpan('today', NOW).from).toBe(localDay(2026, 11, 18))
    expect(presetSpan('7d', NOW).from).toBe(localDay(2026, 11, 12))
    expect(presetSpan('30d', NOW).from).toBe(localDay(2026, 10, 20))
    expect(presetSpan('month', NOW).from).toBe(localDay(2026, 11, 1))
    expect(apiQuery(fromQuery({ range: 'today' }), NOW)).toEqual({ from: String(localDay(2026, 11, 18)) })
  })

  it('sends flagged and the search only for Logs', () => {
    const f = fromQuery({ flagged: '1', q: 'chat-4' })
    expect(apiQuery(f, NOW)).not.toHaveProperty('flagged')
    expect(apiQuery(f, NOW)).not.toHaveProperty('q')
    expect(apiQuery(f, NOW, { logsOnly: true })).toMatchObject({ flagged: '1', q: 'chat-4' })
  })

  it('says the range in words', () => {
    expect(rangeText(fromQuery({}))).toBe('Last 30 days')
    expect(rangeText(fromQuery({ from: String(localDay(2026, 11, 3)), to: String(localDay(2026, 11, 10)) }))).toBe('3 Nov to 9 Nov')
    const hour = new Date(2026, 10, 12, 9).getTime()
    expect(rangeText(fromQuery({ from: String(hour), to: String(hour + 3_600_000) }))).toBe('12 Nov 09:00 to 10:00')
  })
})

describe('the CSV link', () => {
  it('asks for the same rows as the table, with flagged and the search', () => {
    const f = fromQuery({ range: '7d', namespace: 'support', status: 'failed', flagged: '1', q: 'T-48' })
    const href = csvHref(f, NOW)
    const url = new URL(href, 'http://gateway.test')
    expect(url.pathname).toBe('/admin/api/logs.csv')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      from: String(localDay(2026, 11, 12)), namespace: 'support', status: 'failed', flagged: '1', q: 'T-48',
    })
  })

  it('carries an alert link through unchanged', () => {
    const href = csvHref(fromQuery({ from: '1763463600000', to: '1763467200000', owner: 'u-mira' }), NOW)
    expect(href).toBe('/admin/api/logs.csv?from=1763463600000&to=1763467200000&owner=u-mira')
  })
})

describe('the Logs total', () => {
  const o = { totals: { calls: 4736, rejected: 43 }, ruleChecks: { calls: 537 } } as unknown as Overview
  it('leaves out the rule-check rows the list hides', () => {
    expect(matchedCalls(o, undefined)).toBe(4736 + 43 - 537)
  })
  it('keeps them when the filter names the rule-check namespace', () => {
    expect(matchedCalls(o, 'gateway.rules')).toBe(4736 + 43)
  })
})
