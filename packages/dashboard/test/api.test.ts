import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, runCall, setUnauthorizedHandler } from '../src/api'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

afterEach(() => {
  vi.unstubAllGlobals()
  setUnauthorizedHandler(() => {})
})

describe('api', () => {
  it('sends x-gw-csrf: 1 and a JSON body on a write', async () => {
    const fetchMock = vi.fn(async () => json(201, { name: 'support.chat' }))
    vi.stubGlobal('fetch', fetchMock)
    const out = await api<{ name: string }>('/namespaces', { body: { name: 'support.chat' } })
    expect(out.name).toBe('support.chat')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/admin/api/namespaces')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['x-gw-csrf']).toBe('1')
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
    expect(init.body).toBe('{"name":"support.chat"}')
    expect(init.credentials).toBe('same-origin')
  })

  it('sends the header on a read too, and builds the query without empty values', async () => {
    const fetchMock = vi.fn(async () => json(200, { items: [], nextCursor: null }))
    vi.stubGlobal('fetch', fetchMock)
    await api('/keys', { query: { limit: 50, cursor: '', provider: undefined } })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/admin/api/keys?limit=50')
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>)['x-gw-csrf']).toBe('1')
  })

  it('maps the gateway error shape to an ApiError with message and fix', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(409, { error: { code: 'conflict', message: 'A key with this label exists.', fix: 'Pick another label.' } })))
    const err = await api('/keys', { body: {} }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 409, code: 'conflict', message: 'A key with this label exists.', fix: 'Pick another label.' })
  })

  it('gives a plain message when the body is not the error shape', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad gateway', { status: 502 })))
    const err = await api('/state').catch((e: unknown) => e)
    expect(err).toMatchObject({ status: 502, code: 'http_502' })
  })

  it('sends a 401 to the sign-in handler', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: { code: 'not_signed_in', message: 'You are not signed in.', fix: 'Sign in at /admin.' } })))
    const handler = vi.fn()
    setUnauthorizedHandler(handler)
    await expect(api('/keys')).rejects.toMatchObject({ status: 401, code: 'not_signed_in' })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('leaves a 401 to the caller when it handles it, such as a wrong sign-in code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: { code: 'forbidden', message: 'The code is not right.', fix: '' } })))
    const handler = vi.fn()
    setUnauthorizedHandler(handler)
    await expect(api('/signin/code', { body: {}, handle401: true })).rejects.toBeInstanceOf(ApiError)
    expect(handler).not.toHaveBeenCalled()
  })

  it('turns a network failure into an ApiError that says the gateway did not answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(api('/state')).rejects.toMatchObject({ status: 0, code: 'network', message: 'The gateway did not answer.' })
  })

  it('sends a test call to /v1/run with the token and without the admin header', async () => {
    const fetchMock = vi.fn(async () => json(200, { request_id: 'r', model: 'fake/echo', provider: 'fake', output: { text: 'Hi', finish_reason: 'stop' }, usage: {} }))
    vi.stubGlobal('fetch', fetchMock)
    await runCall('gw_secret', { envelope_version: '1' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const headers = init.headers as Record<string, string>
    expect(url).toBe('/v1/run')
    expect(headers.authorization).toBe('Bearer gw_secret')
    expect(headers['x-gw-csrf']).toBeUndefined()
  })
})
