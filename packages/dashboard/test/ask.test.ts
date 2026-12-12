import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api'
import { askError, askReport, askState, canAsk, chartValue, closeAsk, costText, coverText, history, newChat, openAsk, rangeText, resetAsk, safeChart, send, turnOnAndAsk } from '../src/ask'
import { session } from '../src/session'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const signIn = (role: 'admin' | 'viewer' | 'engineer') => {
  session.state = { needsSetup: false, setupNeedsCode: false, signedIn: true, user: { id: 'u1', email: 'a@example.com', name: 'Ada', role }, signIn: { email: true, emailDelivery: false, password: true, oidc: [] } }
}
const chart = { type: 'bar', title: 'Spend by app', unit: 'usd', labels: ['billing', 'support'], series: [{ name: 'Spend', values: [3, 1.25] }] }
const answer = { text: 'Billing spent most.', chart, model: 'm', costUsd: 0.002, range: { from: '2026-11-12', to: '2026-12-11' } }

beforeEach(() => {
  resetAsk()
  signIn('admin')
})
afterEach(() => vi.unstubAllGlobals())

describe('safeChart', () => {
  it('keeps a valid chart and strips markup characters from its text', () => {
    expect(safeChart(chart)).toEqual(chart)
    const out = safeChart({ ...chart, title: '<img src=x onerror=alert(1)>', labels: ['<b>a</b>', 'b'] })!
    expect(out.title).toBe('img src=x onerror=alert(1)')
    expect(out.labels[0]).toBe('ba/b')
  })

  it('drops a chart with a bad type, unit, or values', () => {
    expect(safeChart(null)).toBeNull()
    expect(safeChart({ ...chart, type: 'pie' })).toBeNull()
    expect(safeChart({ ...chart, unit: 'eur' })).toBeNull()
    expect(safeChart({ ...chart, labels: [] })).toBeNull()
    expect(safeChart({ ...chart, series: [{ name: 's', values: [1] }] })).toBeNull()
    expect(safeChart({ ...chart, series: [{ name: 's', values: [1, 'x'] }] })).toBeNull()
    expect(safeChart({ ...chart, series: [] })).toBeNull()
  })

  it('clamps labels, series and values', () => {
    const many = { ...chart, labels: Array.from({ length: 40 }, (_, i) => `d${i}`), series: Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, values: Array(45).fill(1) })) }
    const out = safeChart(many)!
    expect(out.labels).toHaveLength(31)
    expect(out.series).toHaveLength(3)
    expect(out.series[0]!.values).toHaveLength(31)
  })
})

describe('formatting', () => {
  it('formats a value in the chart unit', () => {
    expect(chartValue('usd', 3)).toBe('$3.00')
    expect(chartValue('calls', 12480)).toBe('12,480')
    expect(chartValue('percent', 12.345)).toBe('12.3%')
  })

  it('writes the range as two days, or one', () => {
    expect(rangeText({ from: '2026-11-12', to: '2026-12-11' })).toBe('12 Nov to 11 Dec')
    expect(rangeText({ from: '2026-12-11', to: '2026-12-11' })).toBe('11 Dec')
  })
})

describe('the foot line', () => {
  it('says "free" and "less than a cent" instead of tiny figures', () => {
    expect(costText(0)).toBe('free')
    expect(costText(0.000048)).toBe('less than a cent')
    expect(costText(0.0062)).toBe('$0.0062')
    expect(costText(1.5)).toBe('$1.50')
  })

  it('names the range and the filters the answer counted', () => {
    const plan = { groupBy: null, metric: 'spend' as const, filter: { app: 'billing', caller: 'Ada' }, unmatched: {}, fallback: false }
    expect(coverText({ range: { from: '2026-12-01', to: '2026-12-07' }, plan })).toBe('1 Dec to 7 Dec · app billing · caller Ada')
    expect(coverText({ range: { from: '2026-12-01', to: '2026-12-07' } })).toBe('1 Dec to 7 Dec')
  })

  it('writes a reached spending limit with its reset time', () => {
    const e = askError(new ApiError(429, 'budget_exceeded', 'The spending limit for the whole gateway is reached, so Ask is paused until 2026-12-13T00:00:00Z.', 'x'))
    expect(e.message).toMatch(/^The spending limit for the whole gateway is reached, so Ask is paused until \S.*\.$/)
    expect(e.fix).toBe('An admin can raise the limit on the Alerts and limits page.')
    expect(askError(new ApiError(429, 'rate_limited', 'Too many.', 'Wait.')).message).toBe('Too many.')
  })
})

describe('history', () => {
  it('starts with a question, keeps the newest 12 and cuts each to 2000 characters', () => {
    const turns = Array.from({ length: 15 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `m${i}`.padEnd(2500, '.') }))
    const out = history(turns)
    expect(out[0]!.role).toBe('user')
    expect(out.length).toBeLessThanOrEqual(12)
    expect(out.every((m) => m.content.length <= 2000)).toBe(true)
    expect(history([{ role: 'user', content: 'a' }, { role: 'assistant', content: '' }, { role: 'user', content: 'b' }])).toEqual([{ role: 'user', content: 'a' }, { role: 'user', content: 'b' }])
  })
})

describe('the conversation', () => {
  it('sends the question with the page language, and adds the answer with its checked chart', async () => {
    const fetchMock = vi.fn(async () => json(200, answer))
    vi.stubGlobal('fetch', fetchMock)
    await send('  What did we spend?  ')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/admin/api/insights/ask')
    expect(JSON.parse(String(init.body))).toEqual({ messages: [{ role: 'user', content: 'What did we spend?' }], language: 'en' })
    expect(askState.turns).toHaveLength(2)
    expect(askState.turns[1]).toMatchObject({ role: 'assistant', content: 'Billing spent most.', chart, model: 'm', range: answer.range })
    expect(askState.busy).toBeNull()
  })

  it('puts a failed question back in the box', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(429, { error: { code: 'rate_limited', message: 'Too many.', fix: 'Wait.' } })))
    await send('Spend?')
    expect(askState.turns).toHaveLength(0)
    expect(askState.draft).toBe('Spend?')
    expect(askState.error?.message).toBe('Too many.')
  })

  it('does not add an answer to a chat started after the question', async () => {
    let answerNow: (r: Response) => void = () => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((ok) => { answerNow = ok })))
    const pending = send('Spend?')
    newChat()
    answerNow(json(200, answer))
    await pending
    expect(askState.turns).toHaveLength(0)
  })

  it('turns Ask on and sends the question in the box', async () => {
    askState.settings = { enabled: false, model: null }
    askState.draft = 'Spend?'
    const fetchMock = vi.fn(async (url: string) => json(200, url.endsWith('/ask') ? answer : { ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    await turnOnAndAsk()
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/admin/api/insights', '/admin/api/insights/ask'])
    expect(askState.settings).toEqual({ enabled: true, model: null })
    expect(askState.turns).toHaveLength(2)
  })

  it('"Generate report" opens the drawer and writes the full report into the conversation', async () => {
    const report = { text: '## Summary\nSpend was $3.', model: 'm', costUsd: 0.01, range: { from: '2026-12-01', to: '2026-12-07' } }
    const fetchMock = vi.fn(async (url: string) => json(200, url.endsWith('/report') ? report : { enabled: true, model: null }))
    vi.stubGlobal('fetch', fetchMock)
    await askReport({ from: '1' }, 'Report on 1 Dec to 7 Dec')
    expect(askState.open).toBe(true)
    const [, init] = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/report')) as unknown as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({ filter: { from: '1' }, language: 'en' })
    expect(askState.turns[1]).toMatchObject({ role: 'assistant', content: report.text, range: report.range })
    expect(history(askState.turns)).toEqual([{ role: 'user', content: 'Report on 1 Dec to 7 Dec' }, { role: 'assistant', content: '## Summary\nSpend was $3.' }])
    closeAsk()
    expect(askState.open).toBe(false)
  })

  it('with Ask off, the report waits for an admin to turn it on', async () => {
    const fetchMock = vi.fn(async (url: string) => json(200, url.endsWith('/report') ? { text: 'R', model: 'm', costUsd: 0 } : url.endsWith('/insights') ? { enabled: false, model: null } : { ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    await askReport({}, 'Report')
    expect(askState.turns).toHaveLength(0)
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/report'))).toBe(false)
    await turnOnAndAsk()
    expect(askState.turns.map((x) => x.content)).toEqual(['Report', 'R'])
  })

  it('is for admins and viewers, not engineers', () => {
    expect(canAsk()).toBe(true)
    signIn('viewer')
    expect(canAsk()).toBe(true)
    signIn('engineer')
    expect(canAsk()).toBe(false)
    openAsk()
    expect(askState.open).toBe(false)
  })
})
