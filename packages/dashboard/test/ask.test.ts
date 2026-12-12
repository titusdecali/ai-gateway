import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askFollowUp, askState, canAsk, chartValue, closeAsk, history, newChat, openAsk, rangeText, resetAsk, safeChart, send, turnOnAndAsk } from '../src/ask'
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

  it('a report follow-up joins the conversation and opens the drawer', () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { enabled: true, model: null })))
    askFollowUp({ label: 'Report on 1 Dec to 7 Dec', text: '## Summary\nSpend was $3.', model: 'm', costUsd: 0.01 })
    expect(askState.open).toBe(true)
    expect(history(askState.turns)).toEqual([{ role: 'user', content: 'Report on 1 Dec to 7 Dec' }, { role: 'assistant', content: '## Summary\nSpend was $3.' }])
    closeAsk()
    expect(askState.open).toBe(false)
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
