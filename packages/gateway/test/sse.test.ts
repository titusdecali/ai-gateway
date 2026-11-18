import { describe, expect, test } from 'vitest'
import { openRouterCost } from '../src/cost'
import { openAIStreamReader, pipeSSE, SAFE_STREAM_ERROR, type LineResult } from '../src/providers/sse'

const enc = new TextEncoder()
/** A source stream that sends each part as its own chunk. `hang` keeps it open after the last part. */
function source(parts: string[], opts: { hang?: boolean; failWith?: Error } = {}) {
  let i = 0
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < parts.length) { c.enqueue(enc.encode(parts[i++]!)); return }
      if (opts.failWith) { c.error(opts.failWith); return }
      if (!opts.hang) c.close()
      else return new Promise<void>(() => {})
    },
    cancel() { cancelled = true },
  })
  return { stream, wasCancelled: () => cancelled }
}
const run = (parts: string[], opts: Parameters<typeof source>[1] = {}, idleTimeoutMs = 5_000) => {
  const src = source(parts, opts)
  const reader = openAIStreamReader(openRouterCost)
  const piped = pipeSSE(src.stream, { idleTimeoutMs, onLine: reader.onLine, usage: reader.usage })
  return { ...piped, src }
}
const text = async (s: ReadableStream<Uint8Array>) => new Response(s).text()

test('a normal stream passes through and usage is read', async () => {
  const { stream, done } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n', 'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1,"cost":0.002}}\n\ndata: [DONE]\n\n'])
  expect(await text(stream)).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1,"cost":0.002}}\n\ndata: [DONE]\n\n')
  expect(await done).toEqual({ usage: { inputTokens: 3, outputTokens: 1, cachedTokens: 0, reportedCostUsd: 0.002 }, end: 'complete' })
})

test('a line split across chunks, CRLF line ends, and a last line with no newline are all read', async () => {
  const { stream, done } = run(['data: {"choices":[{"delta":{"con', 'tent":"Hi"}}]}\r', '\n\r\n', ': OPENROUTER PROCESSING\r\n\r\n', 'data: {"usage":{"prompt_tokens":7,"completion_tokens":2}}'])
  expect(await text(stream)).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n: OPENROUTER PROCESSING\n\ndata: {"usage":{"prompt_tokens":7,"completion_tokens":2}}\n')
  expect((await done).usage).toMatchObject({ inputTokens: 7, outputTokens: 2 })
})

test('bare CR line ends are read', async () => {
  const { stream, done } = run(['data: {"usage":{"prompt_tokens":4,"completion_tokens":4}}\r\rdata: [DONE]\r\r'])
  expect(await text(stream)).toBe('data: {"usage":{"prompt_tokens":4,"completion_tokens":4}}\n\ndata: [DONE]\n\n')
  expect((await done).usage).toMatchObject({ inputTokens: 4, outputTokens: 4 })
})

test('a chunk that ends in a bare CR when the stream ends is read as a line end', async () => {
  const { stream, done } = run(['data: {"usage":{"prompt_tokens":1,"completion_tokens":1}}\r'])
  expect(await text(stream)).toBe('data: {"usage":{"prompt_tokens":1,"completion_tokens":1}}\n')
  expect((await done).usage).toMatchObject({ inputTokens: 1, outputTokens: 1 })
})

test('an error event in the stream is replaced by the safe error and the provider text is kept for the log', async () => {
  const { stream, done, src } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n', 'data: {"error":{"code":502,"message":"upstream secret detail"},"choices":[{"finish_reason":"error"}]}\n\n', 'data: never sent\n\n'])
  const out = await text(stream)
  expect(out).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n' + SAFE_STREAM_ERROR)
  expect(out).not.toContain('upstream secret detail')
  const end = await done
  expect(end.end).toBe('upstream_failed')
  expect(end.detail).toContain('upstream secret detail')
  expect(src.wasCancelled()).toBe(true)
})

test('a provider that stops sending is cut after the idle limit', async () => {
  const { stream, done } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'], { hang: true }, 30)
  expect(await text(stream)).toBe('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n' + SAFE_STREAM_ERROR)
  expect(await done).toMatchObject({ end: 'upstream_failed', detail: 'no data from the provider for 30 ms' })
})

test('a connection error mid-stream ends the stream with the safe error', async () => {
  const { stream, done } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'], { failWith: new Error('socket hang up') })
  expect(await text(stream)).toContain(SAFE_STREAM_ERROR)
  expect(await done).toMatchObject({ end: 'upstream_failed', detail: 'Error: socket hang up' })
})

test('a caller that stops reading is recorded as client_gone and the provider stream is cancelled', async () => {
  const { stream, done, src } = run(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'], { hang: true })
  const r = stream.getReader()
  await r.read()
  await r.cancel()
  expect((await done).end).toBe('client_gone')
  expect(src.wasCancelled()).toBe(true)
})

test('a line longer than the limit ends the stream as upstream_failed', async () => {
  const { stream, done } = run(['data: ' + 'x'.repeat(9 * 1024 * 1024)], { hang: true })
  expect(await text(stream)).toBe(SAFE_STREAM_ERROR)
  expect((await done).end).toBe('upstream_failed')
})

test('many lines that produce no output do not stall the reader', async () => {
  const reader = openAIStreamReader()
  const src = source(['a\n', 'b\n', 'c\n', 'data: [DONE]\n\n'])
  const piped = pipeSSE(src.stream, { idleTimeoutMs: 5_000, usage: reader.usage, onLine: (l) => (l.startsWith('data:') ? { out: l + '\n' } : { out: '' }) })
  expect(await text(piped.stream)).toBe('data: [DONE]\n')
})

test('a very long line sent in small chunks is read in linear time', async () => {
  const chunk = 'x'.repeat(16 * 1024)
  const parts = ['data: ']
  for (let n = 0; n < 4_000_000; n += chunk.length) parts.push(chunk)
  parts.push('\n')
  const started = performance.now()
  const { stream, done } = run(parts)
  const out = await text(stream)
  expect(out).toBe(parts.join(''))
  expect((await done).end).toBe('complete')
  // Loose limit. A search that restarts at the buffer start each chunk is much slower.
  expect(performance.now() - started).toBeLessThan(1000)
})

test('a line handler that throws ends the stream with the safe error and done resolves', async () => {
  let n = 0
  const src = source(['a\n', 'b\n', 'c\n'])
  const piped = pipeSSE(src.stream, { idleTimeoutMs: 5_000, usage: () => { throw new Error('usage broke') }, onLine: (l) => { if (++n === 2) throw new Error('handler broke'); return { out: l + '\n' } } })
  const out = await text(piped.stream)
  expect(out.endsWith(SAFE_STREAM_ERROR)).toBe(true)
  expect(await piped.done).toMatchObject({ end: 'upstream_failed', detail: 'Error: handler broke', usage: { inputTokens: 0 } })
})

describe('onEnd', () => {
  const pipe = (parts: string[], onEnd: () => LineResult, onLine: (l: string) => LineResult = (l) => ({ out: l + '\n' })) =>
    pipeSSE(source(parts).stream, { idleTimeoutMs: 5_000, onLine, usage: () => ({ inputTokens: 0, outputTokens: 0, cachedTokens: 0, reportedCostUsd: null }), onEnd })

  test('output from onEnd is added after the last line and the stream is complete', async () => {
    const { stream, done } = pipe(['data: a\n\n'], () => ({ out: 'data: tail\n\n' }))
    expect((await text(stream)).endsWith('data: tail\n\n')).toBe(true)
    expect((await done).end).toBe('complete')
  })

  test('an error from onEnd ends the stream as upstream_failed', async () => {
    const { stream, done } = pipe(['data: a\n\n'], () => ({ error: 'cut' }))
    expect((await text(stream)).endsWith(SAFE_STREAM_ERROR)).toBe(true)
    const d = await done
    expect(d.end).toBe('upstream_failed')
    expect(d.detail).toBe('cut')
  })

  test('onEnd is not called when the caller cancels', async () => {
    let calls = 0
    const src = source(['data: a\n\n'], { hang: true })
    const { stream, done } = pipeSSE(src.stream, { idleTimeoutMs: 5_000, onLine: (l) => ({ out: l + '\n' }), usage: () => ({ inputTokens: 0, outputTokens: 0, cachedTokens: 0, reportedCostUsd: null }), onEnd: () => { calls++; return { out: '' } } })
    const reader = stream.getReader()
    await reader.read()
    await reader.cancel()
    expect((await done).end).toBe('client_gone')
    expect(calls).toBe(0)
  })

  test('onEnd is not called when an error line already ended the stream', async () => {
    let calls = 0
    const { stream, done } = pipe(['data: bad\n\n'], () => { calls++; return { out: '' } }, () => ({ error: 'boom' }))
    await text(stream)
    expect((await done).end).toBe('upstream_failed')
    expect(calls).toBe(0)
  })
})
