import { describe, expect, it } from 'vitest'
import { createGateway, GatewayError, TIERS } from '../src/index'

type Call = { url: string; method: string; headers: Headers; body: unknown }

/** A fake fetch. It records each call and answers from the list, in order. The last answer repeats. */
function fake(...answers: (() => Response)[]) {
  const calls: Call[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const text = typeof init?.body === 'string' ? init.body : undefined
    calls.push({
      url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers),
      body: text === undefined ? undefined : JSON.parse(text),
    })
    return answers[Math.min(calls.length - 1, answers.length - 1)]!()
  }
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

const RUN_ANSWER = {
  request_id: 'echo', model: 'openai/gpt-x', provider: 'openrouter',
  output: { text: 'Hello', finish_reason: 'stop' },
  usage: { input_tokens: 5, output_tokens: 2, cached_tokens: 1, cost_usd: 0.001, cost_source: 'catalog' },
}

const sse = (text: string, status = 200) => () =>
  new Response(text, { status, headers: { 'content-type': 'text/event-stream', 'x-gw-model': 'openai/gpt-x' } })

const chunk = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`

describe('TIERS', () => {
  it('lists the real tier names', () => {
    expect(TIERS).toEqual(['free', 'cheapest', 'fast-cheap', 'fast-smart', 'smartest'])
  })
})

describe('run', () => {
  it('sends the envelope and headers', async () => {
    const f = fake(json(RUN_ANSWER))
    const gw = createGateway({ baseUrl: 'https://gw.example.com/', token: 'gw_abc', fetch: f.fetch })
    const out = await gw.run({
      namespace: 'billing.summary', tier: 'fast-cheap', messages: [{ role: 'user', content: 'Hi' }],
      purpose: 'test', maxOutputTokens: 50, temperature: 0.2, metadata: { a: 1 }, requestId: 'req-1',
    })
    const c = f.calls[0]!
    expect(c.url).toBe('https://gw.example.com/v1/run')
    expect(c.method).toBe('POST')
    expect(c.headers.get('authorization')).toBe('Bearer gw_abc')
    expect(c.headers.get('content-type')).toBe('application/json')
    expect(c.body).toEqual({
      envelope_version: '1', namespace: 'billing.summary', tier: 'fast-cheap', request_id: 'req-1', purpose: 'test',
      input: { messages: [{ role: 'user', content: 'Hi' }], max_output_tokens: 50, temperature: 0.2, stream: false },
      metadata: { a: 1 },
    })
    expect(out).toEqual({
      text: 'Hello', model: 'openai/gpt-x', provider: 'openrouter', requestId: 'echo', finishReason: 'stop',
      usage: { inputTokens: 5, outputTokens: 2, cachedTokens: 1, costUsd: 0.001, costSource: 'catalog' },
    })
  })

  it('sends model instead of tier, and leaves out unset fields', async () => {
    const f = fake(json(RUN_ANSWER))
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: f.fetch })
    await gw.run({ namespace: 'a', model: 'openai/gpt-x', messages: [{ role: 'user', content: 'Hi' }] })
    const body = f.calls[0]!.body as Record<string, unknown>
    expect(body.model).toBe('openai/gpt-x')
    expect('tier' in body).toBe(false)
    expect('purpose' in body).toBe(false)
    expect('metadata' in body).toBe(false)
    expect(body.input).toEqual({ messages: [{ role: 'user', content: 'Hi' }], stream: false })
  })

  it('makes a new request id for each call', async () => {
    const f = fake(json(RUN_ANSWER))
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: f.fetch })
    const req = { namespace: 'a', tier: 'fast-cheap' as const, messages: [{ role: 'user', content: 'Hi' }] }
    await gw.run(req)
    await gw.run(req)
    const ids = f.calls.map((c) => (c.body as { request_id: string }).request_id)
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(ids[0]).not.toBe(ids[1])
  })

  it('calls a token function for every request', async () => {
    const f = fake(json(RUN_ANSWER), json({ object: 'list', data: [] }), json({ namespace: null, tiers: [] }))
    let n = 0
    const gw = createGateway({ baseUrl: 'https://gw', token: async () => `gw_t${++n}`, fetch: f.fetch })
    await gw.run({ namespace: 'a', tier: 'fast-cheap', messages: [{ role: 'user', content: 'Hi' }] })
    await gw.models()
    await gw.tiers()
    expect(f.calls.map((c) => c.headers.get('authorization'))).toEqual(['Bearer gw_t1', 'Bearer gw_t2', 'Bearer gw_t3'])
  })

  it('throws GatewayError from the error shape', async () => {
    const body = { error: { code: 'budget_exceeded', message: 'Cap reached.', fix: 'Ask an admin.' } }
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: fake(json(body, 429)).fetch })
    const err = await gw.run({ namespace: 'a', tier: 'fast-cheap', messages: [{ role: 'user', content: 'Hi' }] }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GatewayError)
    expect(err).toMatchObject({ code: 'budget_exceeded', message: 'Cap reached.', fix: 'Ask an admin.', status: 429, name: 'GatewayError' })
  })

  it('throws GatewayError when the error body is not JSON', async () => {
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: fake(() => new Response('<html>bad gateway</html>', { status: 502 })).fetch })
    const err = await gw.models().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GatewayError)
    expect(err).toMatchObject({ code: 'http_error', status: 502 })
    expect((err as GatewayError).message).not.toContain('<html>')
  })

  it('carries the request_id on a 409 error', async () => {
    const body = { error: { code: 'budget_exceeded', message: 'Cap reached.', fix: 'Ask an admin.' } }
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: fake(json(body, 409)).fetch })
    const err = await gw.run({ namespace: 'a', tier: 'fast-cheap', messages: [{ role: 'user', content: 'Hi' }], requestId: 'my-req-123' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GatewayError)
    expect((err as GatewayError).requestId).toBe('my-req-123')
  })
})

describe('stream', () => {
  const messages = [{ role: 'user', content: 'Hi' }]

  it('yields text pieces, then sets usage', async () => {
    const usage = { prompt_tokens: 7, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2 } }
    const body = chunk('Hel') + chunk('lo') + `data: ${JSON.stringify({ choices: [], usage })}\n\n` + 'data: [DONE]\n\n'
    const f = fake(sse(body))
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: f.fetch })
    const s = gw.stream({ namespace: 'a', tier: 'fast-cheap', messages })
    expect(s.usage).toBeNull()
    const pieces: string[] = []
    for await (const p of s) pieces.push(p)
    expect(pieces).toEqual(['Hel', 'lo'])
    expect(s.usage).toEqual({ inputTokens: 7, outputTokens: 3, cachedTokens: 2 })
    expect(s.model).toBe('openai/gpt-x')
    expect((f.calls[0]!.body as { input: { stream: boolean } }).input.stream).toBe(true)
  })

  it('handles events split across network chunks', async () => {
    const whole = chunk('Hi') + chunk('!') + 'data: [DONE]\n\n'
    const bytes = new TextEncoder().encode(whole)
    const body = new ReadableStream<Uint8Array>({
      start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close() },
    })
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: fake(() => new Response(body, { headers: { 'x-gw-model': 'm' } })).fetch })
    const pieces: string[] = []
    for await (const p of gw.stream({ namespace: 'a', tier: 'fast-cheap', messages })) pieces.push(p)
    expect(pieces).toEqual(['Hi', '!'])
  })

  it('throws the safe stream error the gateway sends when a provider fails', async () => {
    const body = chunk('Part') +
      'data: {"error":{"code":"provider_error","message":"The provider failed during the stream."}}\n\ndata: [DONE]\n\n'
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: fake(sse(body)).fetch })
    const pieces: string[] = []
    const err = await (async () => { for await (const p of gw.stream({ namespace: 'a', tier: 'fast-cheap', messages })) pieces.push(p) })().catch((e: unknown) => e)
    expect(pieces).toEqual(['Part'])
    expect(err).toBeInstanceOf(GatewayError)
    expect(err).toMatchObject({ code: 'provider_error', message: 'The provider failed during the stream.' })
  })

  it('throws GatewayError when the call is refused before the stream starts', async () => {
    const body = { error: { code: 'token_expired', message: 'Expired.', fix: 'Get a new token.' } }
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: fake(json(body, 401)).fetch })
    const err = await (async () => { for await (const _ of gw.stream({ namespace: 'a', tier: 'fast-cheap', messages })) { /* none */ } })().catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'token_expired', status: 401 })
  })
})

describe('openaiOptions', () => {
  it('gives base URL, key, and headers', () => {
    const gw = createGateway({ baseUrl: 'https://gw.example.com/', token: 'gw_abc' })
    const o = gw.openaiOptions({ namespace: 'billing.summary', tier: 'fast-cheap', purpose: 'demo' })
    expect(o.baseURL).toBe('https://gw.example.com/v1')
    expect(o.apiKey).toBe('gw_abc')
    expect(o.defaultHeaders).toEqual({ 'X-GW-Namespace': 'billing.summary', 'X-GW-Tier': 'fast-cheap', 'X-GW-Purpose': 'demo' })
    expect(typeof o.fetch).toBe('function')
    expect(Object.keys(gw.openaiOptions({ namespace: 'a' }).defaultHeaders)).toEqual(['X-GW-Namespace'])
  })

  it('adds a new request id to each request and keeps caller headers', async () => {
    const f = fake(json({}))
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: f.fetch })
    const o = gw.openaiOptions({ namespace: 'a', tier: 'fast-cheap' })
    await o.fetch('https://gw/v1/chat/completions', { method: 'POST', headers: { 'X-GW-Namespace': 'a', 'X-Custom': 'yes' }, body: '{}' })
    await o.fetch('https://gw/v1/chat/completions', { method: 'POST', headers: { 'X-Custom': 'yes' }, body: '{}' })
    const [a, b] = f.calls.map((c) => c.headers)
    expect(a!.get('x-gw-request-id')).toMatch(/^[0-9a-f-]{36}$/)
    expect(a!.get('x-gw-request-id')).not.toBe(b!.get('x-gw-request-id'))
    expect(a!.get('x-custom')).toBe('yes')
    expect(a!.get('x-gw-namespace')).toBe('a')
  })

  it('keeps one request id across the OpenAI package\'s own retries of a call', async () => {
    const f = fake(json({}))
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: f.fetch })
    const o = gw.openaiOptions({ namespace: 'a' })
    const body = '{"messages":[{"role":"user","content":"hi"}]}'
    const first = { method: 'POST', headers: { 'x-stainless-retry-count': '0' }, body }
    await o.fetch('https://gw/v1/chat/completions', first)
    await o.fetch('https://gw/v1/chat/completions', { ...first, headers: { 'x-stainless-retry-count': '1' } })
    await o.fetch('https://gw/v1/chat/completions', { ...first, headers: { 'x-stainless-retry-count': '2' } })
    // A different call, and the same text sent again as a new call, each get a new id.
    await o.fetch('https://gw/v1/chat/completions', { method: 'POST', headers: { 'x-stainless-retry-count': '0' }, body: '{"other":1}' })
    await o.fetch('https://gw/v1/chat/completions', first)
    const ids = f.calls.map((c) => c.headers.get('x-gw-request-id'))
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).toBe(ids[0])
    expect(ids[3]).not.toBe(ids[0])
    expect(ids[4]).not.toBe(ids[0])
  })

  it('uses a token function in the fetch it returns', async () => {
    const f = fake(json({}))
    let n = 0
    const gw = createGateway({ baseUrl: 'https://gw', token: () => `gw_t${++n}`, fetch: f.fetch })
    const o = gw.openaiOptions({ namespace: 'a' })
    expect(o.apiKey).not.toBe('')
    await o.fetch('https://gw/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ignored' }, body: '{}' })
    await o.fetch('https://gw/v1/chat/completions', { method: 'POST', body: '{}' })
    expect(f.calls.map((c) => c.headers.get('authorization'))).toEqual(['Bearer gw_t1', 'Bearer gw_t2'])
  })
})

describe('models and tiers', () => {
  it('lists models', async () => {
    const f = fake(json({ object: 'list', data: [{ id: 'openai/gpt-x', provider: 'openrouter' }] }))
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: f.fetch })
    expect(await gw.models()).toEqual([{ id: 'openai/gpt-x', provider: 'openrouter' }])
    expect(f.calls[0]!.url).toBe('https://gw/v1/models')
    expect(f.calls[0]!.method).toBe('GET')
  })

  it('lists tiers, with an optional namespace in the query', async () => {
    const f = fake(json({ namespace: 'a.b', tiers: [{ tier: 'fast-cheap', model: 'm', fallbacks: [] }] }))
    const gw = createGateway({ baseUrl: 'https://gw', token: 'gw_abc', fetch: f.fetch })
    expect(await gw.tiers('a.b')).toEqual([{ tier: 'fast-cheap', model: 'm', fallbacks: [] }])
    await gw.tiers()
    expect(f.calls.map((c) => c.url)).toEqual(['https://gw/v1/tiers?namespace=a.b', 'https://gw/v1/tiers'])
  })
})
