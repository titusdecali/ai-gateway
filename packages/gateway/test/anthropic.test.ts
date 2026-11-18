import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { PROVIDERS } from '../src/providers'
import { SAFE_STREAM_ERROR } from '../src/providers/sse'
import { ProviderError, type ProviderRequest } from '../src/providers/types'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const T = { totalMs: 1000, firstByteMs: 1000, idleMs: 1000 }
const base: ProviderRequest = { model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 50, temperature: null, stream: false, passthrough: {}, timeouts: T }
const adapter = PROVIDERS.anthropic!

interface Seen { calls: number; url: string; headers: Record<string, string>; body: Record<string, unknown> }
function fake(respond: () => Response): { fetchFn: typeof fetch; seen: Seen } {
  const seen: Seen = { calls: 0, url: '', headers: {}, body: {} }
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.calls++
    seen.url = url
    seen.headers = init.headers as Record<string, string>
    seen.body = JSON.parse(init.body as string)
    return respond()
  }) as unknown as typeof fetch
  return { fetchFn, seen }
}
const okJson = () => new Response(fx('anthropic-message.json'), { status: 200 })

test('request shape', async () => {
  const { fetchFn, seen } = fake(okJson)
  await adapter.call({
    ...base, temperature: 0.2, passthrough: { stop: ['END'], seed: 7 },
    messages: [
      { role: 'system', content: 'Be brief' }, { role: 'developer', content: 'Use USD' }, { role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' },
      { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] },
    ],
  }, 'sk-ant-test', fetchFn)
  expect(seen.url).toBe('https://api.anthropic.com/v1/messages')
  expect(seen.headers['x-api-key']).toBe('sk-ant-test')
  expect(seen.headers['anthropic-version']).toBe('2026-10-21')
  expect(seen.body).toEqual({
    model: 'claude-haiku-5-5', max_tokens: 50, stream: false, system: 'Be brief\n\nUse USD',
    messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }],
    stop_sequences: ['END'],
  })
  expect(seen.body).not.toHaveProperty('temperature')
  expect(seen.body).not.toHaveProperty('seed')
})

test('default output limit', async () => {
  const { fetchFn, seen } = fake(okJson)
  await adapter.call({ ...base, maxOutputTokens: null }, 'k', fetchFn)
  expect(seen.body.max_tokens).toBe(4096)
})

test('stop as one string', async () => {
  const { fetchFn, seen } = fake(okJson)
  await adapter.call({ ...base, passthrough: { stop: 'END' } }, 'k', fetchFn)
  expect(seen.body.stop_sequences).toEqual(['END'])
})

test('answer', async () => {
  const { fetchFn } = fake(okJson)
  const r = await adapter.call(base, 'k', fetchFn)
  if (r.kind !== 'json') throw new Error('expected json')
  expect(r.text).toBe('The invoice total is $40.')
  expect(r.finishReason).toBe('stop')
  expect(r.usage).toEqual({ inputTokens: 125, outputTokens: 30, cachedTokens: 20, reportedCostUsd: null })
  expect(r.json).toEqual({
    id: 'msg_01', object: 'chat.completion', model: 'claude-haiku-5-5',
    choices: [{ index: 0, message: { role: 'assistant', content: 'The invoice total is $40.' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 125, completion_tokens: 30, total_tokens: 155, prompt_tokens_details: { cached_tokens: 20 } },
  })
})

test.each([['max_tokens', 'length'], ['stop_sequence', 'stop'], ['refusal', 'content_filter'], ['model_context_window_exceeded', 'length'], ['pause_turn', 'pause_turn']])('stop reason %s -> %s', async (reason, expected) => {
  const msg = { ...JSON.parse(fx('anthropic-message.json')), stop_reason: reason }
  const { fetchFn } = fake(() => new Response(JSON.stringify(msg), { status: 200 }))
  const r = await adapter.call(base, 'k', fetchFn)
  if (r.kind !== 'json') throw new Error('expected json')
  expect(r.finishReason).toBe(expected)
})

const chunk = (delta: Record<string, unknown>, finish: string | null) =>
  `data: ${JSON.stringify({ id: 'msg_01', object: 'chat.completion.chunk', model: 'claude-haiku-5-5', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

function streamOf(text: string): Response {
  const bytes = new TextEncoder().encode(text)
  let i = 0
  return new Response(new ReadableStream({ pull(c) { if (i >= bytes.length) return c.close(); c.enqueue(bytes.slice(i, i + 11)); i += 11 } }), { status: 200 })
}

test('stream', async () => {
  const { fetchFn, seen } = fake(() => streamOf(fx('anthropic-stream.txt')))
  const r = await adapter.call({ ...base, stream: true }, 'k', fetchFn)
  if (r.kind !== 'stream') throw new Error('expected stream')
  expect(seen.body.stream).toBe(true)
  const text = await new Response(r.body).text()
  const usageChunk = `data: ${JSON.stringify({ id: 'msg_01', object: 'chat.completion.chunk', model: 'claude-haiku-5-5', choices: [], usage: { prompt_tokens: 35, completion_tokens: 15, total_tokens: 50, prompt_tokens_details: { cached_tokens: 10 } } })}\n\n`
  expect(text).toBe(
    chunk({ role: 'assistant', content: '' }, null) + chunk({ content: 'Hello' }, null) + chunk({ content: ' there' }, null) + chunk({}, 'length') + usageChunk + 'data: [DONE]\n\n',
  )
  expect(await r.done).toEqual({ usage: { inputTokens: 35, outputTokens: 15, cachedTokens: 10, reportedCostUsd: null }, end: 'complete' })
})

test('error event in a stream', async () => {
  const text = 'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_01","model":"m","usage":{"input_tokens":5}}}\n\n'
    + 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'
  const { fetchFn } = fake(() => streamOf(text))
  const r = await adapter.call({ ...base, stream: true }, 'k', fetchFn)
  if (r.kind !== 'stream') throw new Error('expected stream')
  expect((await new Response(r.body).text()).endsWith(SAFE_STREAM_ERROR)).toBe(true)
  const done = await r.done
  expect(done.end).toBe('upstream_failed')
  expect(done.detail).toBe('overloaded_error: Overloaded')
})

test.each([[529, true], [400, false]])('HTTP %i', async (status, retryable) => {
  const { fetchFn } = fake(() => new Response('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', { status }))
  const e = await adapter.call(base, 'k', fetchFn).catch((x) => x)
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(status)
  expect(e.retryable).toBe(retryable)
})

test.each([
  ['tools', { ...base, passthrough: { tools: [{}] } }, 'tools'],
  ['response_format', { ...base, passthrough: { response_format: {} } }, 'response_format'],
  ['an image part', { ...base, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: {} }] }] }, 'text content only'],
  ['a tool role message', { ...base, messages: [{ role: 'tool', content: 'x' }] }, 'tool'],
])('refused before any network call: %s', async (_name, request, detail) => {
  const { fetchFn, seen } = fake(okJson)
  const e = await adapter.call(request, 'k', fetchFn).catch((x) => x)
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(400)
  // An adapter refusal is marked unsupported, so a tier call moves on to the next model.
  expect(e.unsupported).toBe(true)
  expect(e.retryable).toBe(true)
  expect(e.answered).toBe(false)
  expect(e.detail).toContain(detail)
  expect(seen.calls).toBe(0)
})

test('answer that is not JSON', async () => {
  const { fetchFn } = fake(() => new Response('nope', { status: 200 }))
  const e = await adapter.call(base, 'k', fetchFn).catch((x) => x)
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(502)
  expect(e.answered).toBe(true)
})

test('answer with no text block', async () => {
  const { fetchFn } = fake(() => new Response(JSON.stringify({ ...JSON.parse(fx('anthropic-message.json')), content: [] }), { status: 200 }))
  const r = await adapter.call(base, 'k', fetchFn)
  if (r.kind !== 'json') throw new Error('expected json')
  expect(r.text).toBe('')
})

test.each([[[]], [[5]]])('stop %j sends no stop_sequences', async (stop) => {
  const { fetchFn, seen } = fake(okJson)
  await adapter.call({ ...base, passthrough: { stop } }, 'k', fetchFn)
  expect(seen.body).not.toHaveProperty('stop_sequences')
})

test('a request with only a system message is refused before the network call', async () => {
  const { fetchFn, seen } = fake(okJson)
  const e = await adapter.call({ ...base, messages: [{ role: 'system', content: 'x' }] }, 'k', fetchFn).catch((x) => x)
  expect(e).toBeInstanceOf(ProviderError)
  expect(e.status).toBe(400)
  expect(seen.calls).toBe(0)
})

test('a stream cut off before message_stop is reported as failed', async () => {
  const full = fx('anthropic-stream.txt')
  const cut = full.slice(0, full.indexOf('event: message_stop'))
  const { fetchFn } = fake(() => streamOf(cut))
  const r = await adapter.call({ ...base, stream: true }, 'k', fetchFn)
  if (r.kind !== 'stream') throw new Error('expected stream')
  expect((await new Response(r.body).text()).endsWith(SAFE_STREAM_ERROR)).toBe(true)
  const done = await r.done
  expect(done.end).toBe('upstream_failed')
  expect(done.detail).toBe('the stream ended before message_stop')
  expect(done.usage).toMatchObject({ inputTokens: 35, outputTokens: 15 })
})
