import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { PROVIDERS } from '../src/providers'
import { tapSSE } from '../src/providers/sse'
import { ProviderError, type ProviderRequest } from '../src/providers/types'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const req: ProviderRequest = { model: 'anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 800, temperature: null, stream: false, passthrough: { top_p: 0.9 }, timeoutMs: 1000 }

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
  expect(JSON.parse(seen!.init.body as string)).toMatchObject({ model: 'anthropic/claude-haiku-5.5', max_tokens: 800, stream: false, top_p: 0.9 })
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
  const { stream, done } = tapSSE(chunked(text, 7))
  expect(await new Response(stream).text()).toBe(text)
  expect(await done).toEqual({ usage: { inputTokens: 120, outputTokens: 30, cachedTokens: 0, reportedCostUsd: 0.00021 }, aborted: false })
})

test('tapSSE reports aborted when the reader cancels early', async () => {
  const { stream, done } = tapSSE(chunked(fx('openrouter-stream.txt'), 7))
  const reader = stream.getReader()
  await reader.read()
  await reader.cancel()
  expect((await done).aborted).toBe(true)
})

test('stream call asks for usage and returns the tapped stream', async () => {
  let body: Record<string, unknown> = {}
  const fetchFn = (async (_u: string, init: RequestInit) => { body = JSON.parse(init.body as string); return new Response(chunked(fx('openrouter-stream.txt'), 50), { status: 200 }) }) as unknown as typeof fetch
  const r = await PROVIDERS.openrouter!.call({ ...req, stream: true }, 'k', fetchFn)
  expect(body).toMatchObject({ stream: true, stream_options: { include_usage: true } })
  if (r.kind !== 'stream') throw new Error('expected stream')
  await new Response(r.body).text()
  expect((await r.done).usage.outputTokens).toBe(30)
})
