import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { openRouterCost } from '../src/cost'
import { PROVIDERS } from '../src/providers'
import { openAIStreamReader, pipeSSE } from '../src/providers/sse'
import { ProviderError, type ProviderRequest } from '../src/providers/types'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const req: ProviderRequest = { model: 'anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 800, temperature: null, stream: false, passthrough: { top_p: 0.9 }, timeouts: { totalMs: 1000, firstByteMs: 1000, idleMs: 1000 } }

const IDLE_MS = 5_000
/** Pipes a provider stream the way the adapter does. */
function tapSSE(body: ReadableStream<Uint8Array>, reportedCost?: (usage: Record<string, unknown>) => number | null) {
  const reader = openAIStreamReader(reportedCost)
  return pipeSSE(body, { idleTimeoutMs: IDLE_MS, onLine: reader.onLine, usage: reader.usage })
}

function chunked(text: string, size: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  let i = 0
  return new ReadableStream({ pull(c) { if (i >= bytes.length) return c.close(); c.enqueue(bytes.slice(i, i + size)); i += size } })
}

test('sends the key, the model, and passthrough fields; reads text and usage', async () => {
  let seen: { url: string; init: RequestInit } | undefined
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(fx('openrouter-chat.json'), { status: 200 }) }) as unknown as typeof fetch
  const r = await PROVIDERS.openrouter!.call(req, 'sk-or-test', fetchFn)
  expect(seen!.url).toBe('https://openrouter.ai/api/v1/chat/completions')
  expect((seen!.init.headers as Record<string, string>).authorization).toBe('Bearer sk-or-test')
  expect(JSON.parse(seen!.init.body as string)).toMatchObject({ model: 'anthropic/claude-haiku-5.5', max_completion_tokens: 800, stream: false, top_p: 0.9 })
  if (r.kind !== 'json') throw new Error('expected json')
  expect(r.text).toBe('The invoice total is $40.')
  expect(r.finishReason).toBe('stop')
  expect(r.usage).toEqual({ inputTokens: 120, outputTokens: 30, cachedTokens: 20, reportedCostUsd: 0.00021 })
})

test.each([[500, true], [429, true], [503, true], [400, false], [401, false]])('status %i -> retryable %s', async (status, retryable) => {
  const fetchFn = (async () => new Response('upstream said no', { status })) as unknown as typeof fetch
  const e = await PROVIDERS.openrouter!.call(req, 'k', fetchFn).catch((x) => x)
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(status); expect(e.retryable).toBe(retryable); expect(e.detail).toBe('upstream said no')
})

test('a timeout or network failure is retryable with status 0', async () => {
  const fetchFn = (async () => { throw new DOMException('timed out', 'TimeoutError') }) as unknown as typeof fetch
  const e = await PROVIDERS.openrouter!.call(req, 'k', fetchFn).catch((x) => x)
  expect(e).toBeInstanceOf(ProviderError); expect(e.status).toBe(0); expect(e.retryable).toBe(true)
})

test('tapSSE passes bytes through unchanged and reads usage, with chunks split anywhere', async () => {
  const text = fx('openrouter-stream.txt')
  const { stream, done } = tapSSE(chunked(text, 7), openRouterCost)
  expect(await new Response(stream).text()).toBe(text)
  expect(await done).toEqual({ usage: { inputTokens: 120, outputTokens: 30, cachedTokens: 0, reportedCostUsd: 0.00021 }, end: 'complete' })
})

test('tapSSE reports aborted when the reader cancels early', async () => {
  const { stream, done } = tapSSE(chunked(fx('openrouter-stream.txt'), 7))
  const reader = stream.getReader()
  await reader.read()
  await reader.cancel()
  expect((await done).end).toBe('client_gone')
})

test('stream call returns the tapped stream', async () => {
  let body: Record<string, unknown> = {}
  const fetchFn = (async (_u: string, init: RequestInit) => { body = JSON.parse(init.body as string); return new Response(chunked(fx('openrouter-stream.txt'), 50), { status: 200 }) }) as unknown as typeof fetch
  const r = await PROVIDERS.openrouter!.call({ ...req, stream: true }, 'k', fetchFn)
  expect(body).toMatchObject({ stream: true })
  if (r.kind !== 'stream') throw new Error('expected stream')
  await new Response(r.body).text()
  expect((await r.done).usage.outputTokens).toBe(30)
})

// ---- review fixes ----
const okJson = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch
const callWith = (fetchFn: typeof fetch, r: ProviderRequest = req) => PROVIDERS.openrouter!.call(r, 'k', fetchFn).catch((x) => x)
const bytesOf = (text: string) => new TextEncoder().encode(text)
function fromParts(parts: Uint8Array[], thenError?: Error): ReadableStream<Uint8Array> {
  let i = 0
  return new ReadableStream({ pull(c) { if (i < parts.length) { c.enqueue(parts[i++]!); return } if (thenError) c.error(thenError); else c.close() } })
}
async function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const out: number[] = []
  const reader = stream.getReader()
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; out.push(...value) } } catch { /* error is checked by the caller through done */ }
  return Uint8Array.from(out)
}

test('a 200 body that fails while being read is a retryable status-0 ProviderError', async () => {
  const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytesOf('{"choi')); c.error(new Error('connection reset')) } })
  const e = await callWith((async () => new Response(body, { status: 200 })) as unknown as typeof fetch)
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(0); expect(e.retryable).toBe(true); expect(e.detail).toContain('connection reset')
})

test('an error-status body that fails while being read is a status-0 ProviderError', async () => {
  const body = new ReadableStream<Uint8Array>({ start(c) { c.error(new Error('socket closed')) } })
  const e = await callWith((async () => new Response(body, { status: 500 })) as unknown as typeof fetch)
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(0); expect(e.retryable).toBe(true)
})

test('a 200 answer that is not JSON is a 502 ProviderError', async () => {
  const e = await callWith(okJson('<html>gateway page</html>'))
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(502); expect(e.retryable).toBe(true); expect(e.detail).toBe('invalid JSON in provider answer')
})

test.each([[429, 429, true], [503, 503, true], [400, 400, false], [undefined, 502, true], ['x', 502, true], [200, 502, true]])('a 200 answer with error.code %s -> status %i, retryable %s', async (code, status, retryable) => {
  const e = await callWith(okJson(JSON.stringify({ error: { code, message: 'model overloaded' } })))
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(status); expect(e.retryable).toBe(retryable); expect(e.detail).toBe('model overloaded')
})

test('an error object without a string message gets the default detail', async () => {
  const e = await callWith(okJson(JSON.stringify({ error: { code: 400 } })))
  expect(e.status).toBe(400); expect(e.detail).toBe('provider returned an error object')
})

test.each([['no choices field', '{"id":"x"}'], ['empty choices', '{"choices":[]}'], ['choices not an array', '{"choices":"no"}']])('a 200 answer with %s is a 502 ProviderError', async (_n, body) => {
  const e = await callWith(okJson(body))
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(502); expect(e.detail).toBe('provider answer has no choices')
})

test('tapSSE reads a final usage line that has no trailing newline, bytes unchanged', async () => {
  const text = 'data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: {"usage":{"prompt_tokens":5,"completion_tokens":2,"cost":0.5}}'
  const { stream, done } = tapSSE(chunked(text, 9), openRouterCost)
  expect(await new Response(stream).text()).toBe(text + '\n')
  expect(await done).toEqual({ usage: { inputTokens: 5, outputTokens: 2, cachedTokens: 0, reportedCostUsd: 0.5 }, end: 'complete' })
})

test('tapSSE: an upstream error partway ends the output with the safe error and done resolves upstream_failed', async () => {
  const { stream, done } = tapSSE(fromParts([bytesOf('data: {"a":1}\n\n')], new Error('upstream died')))
  expect(new TextDecoder().decode(await drain(stream))).toContain('provider_error')
  expect((await done).end).toBe('upstream_failed')
})

test('tapSSE skips a data line that is not JSON and still reads later usage', async () => {
  const text = 'data: not json at all\n\ndata: {"usage":{"prompt_tokens":3,"completion_tokens":4}}\n\ndata: [DONE]\n\n'
  const { stream, done } = tapSSE(chunked(text, 11))
  expect(await new Response(stream).text()).toBe(text)
  expect((await done).usage).toMatchObject({ inputTokens: 3, outputTokens: 4 })
})

test('tapSSE: the last usage object wins and a later usage:null does not erase it', async () => {
  const text = 'data: {"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: {"usage":{"prompt_tokens":7,"completion_tokens":8}}\n\ndata: {"usage":null}\n\n'
  const { stream, done } = tapSSE(chunked(text, 13))
  await new Response(stream).text()
  expect((await done).usage).toMatchObject({ inputTokens: 7, outputTokens: 8 })
})

test('tapSSE passes a multi-byte character split across chunks unchanged', async () => {
  const all = bytesOf('data: {"choices":[{"delta":{"content":"é你"}}]}\n\n')
  const cut = all.indexOf(0xc3) + 1 // between the two bytes of the first character
  const { stream } = tapSSE(fromParts([all.slice(0, cut), all.slice(cut)]))
  expect(Array.from(await drain(stream))).toEqual(Array.from(all))
})

test('ProviderError detail is cut to 500 characters', async () => {
  const e = await callWith((async () => new Response('x'.repeat(2000), { status: 500 })) as unknown as typeof fetch)
  expect(e.detail).toHaveLength(500)
})

test('status-0 detail is cut to 500 characters', async () => {
  const e = await callWith((async () => { throw new Error('y'.repeat(2000)) }) as unknown as typeof fetch)
  expect(e.status).toBe(0); expect(e.detail.length).toBeLessThanOrEqual(500)
})

test('ProviderError has its own name', () => {
  expect(new ProviderError(500, 'x').name).toBe('ProviderError')
})

test('the fetch call receives an abort signal', async () => {
  let signal: unknown
  await callWith((async (_u: string, init: RequestInit) => { signal = init.signal; return new Response(fx('openrouter-chat.json')) }) as unknown as typeof fetch)
  expect(signal).toBeInstanceOf(AbortSignal)
})

test.each([
  ['invalid JSON', 'not json'],
  ['a body that is not an object', '[1,2]'],
  ['no choices', '{"id":"x"}'],
])('a 200 answer with %s is marked answered', async (_n, body) => {
  const e = await callWith(okJson(body))
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.answered).toBe(true)
})

test('answered is false for HTTP 500, a timeout, and a 200 body with an error object', async () => {
  const e500 = await callWith(okJson('down', 500))
  const timeout = await callWith((async () => { throw new DOMException('timed out', 'TimeoutError') }) as unknown as typeof fetch)
  const errBody = await callWith(okJson('{"error":{"code":429,"message":"slow down"}}'))
  const errNoCode = await callWith(okJson('{"error":{"message":"bad"}}'))
  for (const e of [e500, timeout, errBody, errNoCode]) {
    expect(e).toBeInstanceOf(ProviderError)
    expect(e.answered).toBe(false)
  }
})

// ---- per-provider settings ----
async function sentBody(adapter: string, r: ProviderRequest, answer = fx('openrouter-chat.json')) {
  let seen: { url: string; body: Record<string, unknown> } | undefined
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen = { url, body: JSON.parse(init.body as string) }
    return new Response(r.stream ? chunked(fx('openrouter-stream.txt'), 50) : answer, { status: 200 })
  }) as unknown as typeof fetch
  const result = await PROVIDERS[adapter]!.call(r, 'k', fetchFn)
  if (result.kind === 'stream') await new Response(result.body).text()
  return { ...seen!, result }
}
const limited = { ...req, maxOutputTokens: 50 }

test('openrouter: max_completion_tokens, no stream_options', async () => {
  const { body } = await sentBody('openrouter', { ...limited, stream: true })
  expect(body.max_completion_tokens).toBe(50)
  expect(body).not.toHaveProperty('max_tokens')
  expect(body).not.toHaveProperty('stream_options')
})

test('openai: max_completion_tokens and stream_options.include_usage', async () => {
  const { body } = await sentBody('openai', { ...limited, stream: true })
  expect(body.max_completion_tokens).toBe(50)
  expect(body.stream_options).toEqual({ include_usage: true })
})

test('zenmux: its own URL, max_completion_tokens, no stream_options on a plain call', async () => {
  const { url, body } = await sentBody('zenmux', limited)
  expect(url).toBe('https://zenmux.ai/api/v1/chat/completions')
  expect(body.max_completion_tokens).toBe(50)
  expect(body).not.toHaveProperty('stream_options')
})

test('google: its own URL and max_tokens', async () => {
  const { url, body } = await sentBody('google', limited)
  expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions')
  expect(body.max_tokens).toBe(50)
  expect(body).not.toHaveProperty('max_completion_tokens')
})

test('a provider with no cost reader ignores a cost in the usage object', async () => {
  const answer = JSON.stringify({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 9 } })
  const { result } = await sentBody('openai', limited, answer)
  if (result.kind !== 'json') throw new Error('expected json')
  expect(result.usage.reportedCostUsd).toBeNull()
})

test('openrouter reads the cost in the usage object', async () => {
  const answer = JSON.stringify({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.00021 } })
  const { result } = await sentBody('openrouter', limited, answer)
  if (result.kind !== 'json') throw new Error('expected json')
  expect(result.usage.reportedCostUsd).toBe(0.00021)
})

// ---- timeouts ----
/** A fetch that waits for the abort signal, then rejects with its reason. */
const hangingFetch = (async (_u: string, init: RequestInit) => new Promise<Response>((_res, rej) => {
  init.signal!.addEventListener('abort', () => rej(init.signal!.reason))
})) as unknown as typeof fetch

test('a non-streamed call that gets no answer within totalMs is a status-0 TimeoutError', async () => {
  const e = await callWith(hangingFetch, { ...req, timeouts: { totalMs: 20, firstByteMs: 60_000, idleMs: 60_000 } })
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(0); expect(e.detail).toContain('TimeoutError')
})

test('a streamed call that gets no headers within firstByteMs is a status-0 ProviderError', async () => {
  const e = await callWith(hangingFetch, { ...req, stream: true, timeouts: { totalMs: 60_000, firstByteMs: 20, idleMs: 60_000 } })
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(0)
})

test('a non-streamed body that never finishes is cut at totalMs as a status-0 ProviderError', async () => {
  const fetchFn = (async (_u: string, init: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(c) { init.signal!.addEventListener('abort', () => c.error(init.signal!.reason)) },
    })
    return new Response(body, { status: 200 })
  }) as unknown as typeof fetch
  const e = await callWith(fetchFn, { ...req, timeouts: { totalMs: 20, firstByteMs: 60_000, idleMs: 60_000 } })
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(0)
})

test('a stream that outlives firstByteMs is not cut once it has started', async () => {
  const fetchFn = (async (_u: string, init: RequestInit) => {
    let step = 0
    const body = new ReadableStream<Uint8Array>({
      // Like real fetch: the abort signal also breaks the body.
      start(c) { init.signal!.addEventListener('abort', () => c.error(init.signal!.reason)) },
      async pull(c) {
        if (step === 0) c.enqueue(bytesOf('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'))
        else if (step === 1) { await new Promise((r) => setTimeout(r, 60)); c.enqueue(bytesOf('data: [DONE]\n\n')) }
        else c.close()
        step++
      },
    })
    return new Response(body, { status: 200 })
  }) as unknown as typeof fetch
  const r = await PROVIDERS.openrouter!.call({ ...req, stream: true, timeouts: { totalMs: 60_000, firstByteMs: 20, idleMs: 1000 } }, 'k', fetchFn)
  if (r.kind !== 'stream') throw new Error('expected stream')
  expect(await new Response(r.body).text()).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n')
  expect((await r.done).end).toBe('complete')
})

test.each([
  ['false', false],
  ['0', 0],
  ['an empty string', ''],
])('a stream chunk with "error": %s passes through untouched', async (_n, value) => {
  const line = `data: ${JSON.stringify({ error: value, choices: [{ delta: { content: 'ok' } }] })}\n\n`
  const { stream, done } = tapSSE(chunked(line, 10))
  expect(await new Response(stream).text()).toBe(line)
  expect((await done).end).toBe('complete')
})

test('a stream chunk with "error": "boom" ends the stream with the safe error and keeps the text', async () => {
  const { stream, done } = tapSSE(chunked('data: {"error":"boom"}\n\n', 10))
  const out = await new Response(stream).text()
  expect(out).toContain('provider_error'); expect(out).not.toContain('boom')
  expect(await done).toMatchObject({ end: 'upstream_failed', detail: 'boom' })
})

test('a 200 answer {"error":"boom"} is a ProviderError with that detail', async () => {
  const e = await callWith(okJson('{"error":"boom"}'))
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(502); expect(e.detail).toBe('boom')
})
