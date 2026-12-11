import { describe, expect, it } from 'vitest'
import { delta, highlights, linePoints, spanText } from '../src/compare'
import type { Overview } from '../src/reports'

const DAY = 86_400_000
const totals = (over: Partial<Overview['totals']> = {}): Overview['totals'] => ({
  spend: 0, calls: 0, errors: 0, fallbacks: 0, rejected: 0, spendWithoutRuleChecks: 0, ...over,
})
const overview = (over: Partial<Overview> = {}): Overview => ({
  totals: totals(), series: [], topNamespaces: [], topActors: [], topModels: [], agentsByOwner: [], providers: [],
  attemptsSampled: false, ruleChecks: { spend: 0, calls: 0 }, localUsage: [],
  previous: { from: 0, to: 0, totals: totals(), series: [] }, ...over,
})

describe('delta', () => {
  it('gives a signed percent', () => {
    expect(delta(112, 100)).toMatchObject({ dir: 'up', text: '+12%' })
    expect(delta(50, 100)).toMatchObject({ dir: 'down', text: '-50%' })
  })
  it('calls a tiny change flat', () => {
    expect(delta(100.2, 100)).toMatchObject({ dir: 'flat', text: '0%' })
    expect(delta(0, 0)).toMatchObject({ dir: 'flat', text: '0%' })
  })
  it('has no ratio when the previous value is 0', () => {
    expect(delta(5, 0)).toEqual({ ratio: null, dir: 'up', text: 'new' })
  })
})

describe('spanText', () => {
  it('names hours and days', () => {
    expect(spanText(DAY)).toBe('24 hours')
    expect(spanText(30 * DAY)).toBe('30 days')
    expect(spanText(3_600_000)).toBe('1 hour')
  })

  it('names a range that started part way through a day by the days it touches', () => {
    expect(spanText(29.4 * DAY)).toBe('30 days')
  })
})

describe('highlights', () => {
  // Spend and blocked calls no longer get a card: the headline above already shows both.
  it('says nothing about a small move', () => {
    const h = highlights(overview({ totals: totals({ spend: 10.5 }), previous: { from: 0, to: 0, totals: totals({ spend: 10 }), series: [] } }))
    expect(h).toEqual([])
  })
  it('compares error rates only with enough calls', () => {
    const prev = { from: 0, to: 0, series: [], totals: totals({ calls: 100, errors: 1 }) }
    expect(highlights(overview({ totals: totals({ calls: 100, errors: 5 }), previous: prev })))
      .toContainEqual({ tone: 'bad', figure: '5.0%', label: 'Error rate, up', detail: 'Was 1.0% before.' })
    expect(highlights(overview({ totals: totals({ calls: 10, errors: 5 }), previous: prev }))).toEqual([])
  })
  it('names a model and an app with most of the spend, and a provider with failed tries', () => {
    const h = highlights(overview({
      totals: totals({ spend: 20, spendWithoutRuleChecks: 20, calls: 200, errors: 9, rejected: 1, fallbacks: 3 }),
      topModels: [{ model: 'anthropic/claude-sonnet-4-5', spend: 15, calls: 10 }],
      topNamespaces: [{ namespace: 'eng', spend: 18, calls: 10 }],
      providers: [{ provider: 'anthropic', calls: 1, errors: 0, fallbacks: 0, errorRate: 0, fallbackRate: 0, failedAttempts: 2, attemptFailureRate: 0.021 }],
      previous: { from: 0, to: 0, totals: totals({ spend: 10, calls: 200, errors: 2 }), series: [] },
    }))
    expect(h).toHaveLength(4)
    expect(h).toContainEqual({ tone: 'info', figure: '75%', label: 'Of spend on one model', detail: 'anthropic/claude-sonnet-4-5' })
    expect(h).toContainEqual({ tone: 'info', figure: '90%', label: 'Of spend in one app', detail: 'eng' })
    expect(h).toContainEqual({ tone: 'info', figure: '2', label: 'Failed tries at anthropic', detail: '2.1% of tries at anthropic failed.' })
  })
})

describe('linePoints', () => {
  it('lines up each day with the same day one span earlier and stops at the present', () => {
    const from = 10 * DAY, to = 13 * DAY
    const o = overview({
      series: [{ bucket: 10 * DAY, namespace: 'a', spend: 1, calls: 1 }, { bucket: 10 * DAY, namespace: 'other', spend: 2, calls: 1 }, { bucket: 11 * DAY, namespace: 'a', spend: 4, calls: 2 }],
      previous: { from: 7 * DAY, to: 10 * DAY, totals: totals(), series: [{ bucket: 7 * DAY, spend: 9, calls: 3 }, { bucket: 9 * DAY, spend: 5, calls: 1 }] },
    })
    expect(linePoints(o, from, to, DAY, 'spend', 11 * DAY + 5)).toEqual([
      { at: 10 * DAY, now: 3, before: 9 },
      { at: 11 * DAY, now: 4, before: 0 },
      { at: 12 * DAY, now: null, before: 5 },
    ])
    expect(linePoints(o, from, to, DAY, 'calls', 13 * DAY)[0]).toEqual({ at: 10 * DAY, now: 2, before: 3 })
  })
})
