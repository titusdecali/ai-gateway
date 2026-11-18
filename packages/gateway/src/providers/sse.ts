import { readUsage, type Usage } from '../cost'
import { ERROR_DETAIL_MAX } from './http'
import type { StreamEnd } from './types'

/** What a line handler returns: text to send to the caller ('' sends nothing), or an error that ends the stream. */
export type LineResult = { out: string } | { error: string }

export interface PipeOptions {
  idleTimeoutMs: number
  /** Called once per line, without its line end. */
  onLine: (line: string) => LineResult
  /** Called once, when the stream ends, for the token counts seen so far. */
  usage: () => Usage
}

/** Sent to the caller in place of any provider error. Provider error text can hold request details. */
export const SAFE_STREAM_ERROR =
  'data: {"error":{"code":"provider_error","message":"The provider failed during the stream."}}\n\ndata: [DONE]\n\n'

// One line of a stream holds one event. 8 MB allows an inline image in one event and stops a
// provider that never sends a line end from filling memory.
const MAX_LINE_CHARS = 8 * 1024 * 1024

const LINE_END = /\r\n|\n|\r/

const describe = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : 'stream read failed')

/**
 * Reads a server-sent-event stream line by line and writes what `onLine` returns.
 * Line ends are written as "\n". `done` resolves exactly once, when the stream ends for any reason.
 */
export function pipeSSE(body: ReadableStream<Uint8Array>, o: PipeOptions): { stream: ReadableStream<Uint8Array>; done: Promise<StreamEnd> } {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''
  let settled = false
  let idleHit = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let finish!: (v: StreamEnd) => void
  const done = new Promise<StreamEnd>((r) => { finish = r })

  const settle = (end: StreamEnd['end'], detail?: string) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    finish(detail === undefined ? { usage: o.usage(), end } : { usage: o.usage(), end, detail: detail.slice(0, ERROR_DETAIL_MAX) })
  }
  const armIdle = () => {
    clearTimeout(timer)
    // Cancelling the reader makes the pending read() return, and pull() then sees idleHit.
    timer = setTimeout(() => { idleHit = true; reader.cancel('idle').catch(() => {}) }, o.idleTimeoutMs)
  }
  const failUpstream = (c: ReadableStreamDefaultController<Uint8Array>, detail: string) => {
    c.enqueue(encoder.encode(SAFE_STREAM_ERROR))
    c.close()
    settle('upstream_failed', detail)
    reader.cancel('upstream failed').catch(() => {})
  }

  /** Runs complete lines through onLine. 'ended' means an error closed the stream. */
  const feed = (c: ReadableStreamDefaultController<Uint8Array>, text: string, flush: boolean): 'emitted' | 'nothing' | 'ended' => {
    buffer += text
    let out = ''
    for (;;) {
      const m = LINE_END.exec(buffer)
      let line: string
      // A "\r" at the very end may be the first half of "\r\n". Wait for the next chunk.
      if (m && !(m[0] === '\r' && m.index === buffer.length - 1 && !flush)) {
        line = buffer.slice(0, m.index)
        buffer = buffer.slice(m.index + m[0].length)
      } else if (flush && buffer !== '') {
        line = buffer
        buffer = ''
      } else break
      const r = o.onLine(line)
      if ('error' in r) {
        if (out !== '') c.enqueue(encoder.encode(out))
        failUpstream(c, r.error)
        return 'ended'
      }
      out += r.out
    }
    if (buffer.length > MAX_LINE_CHARS) {
      if (out !== '') c.enqueue(encoder.encode(out))
      failUpstream(c, 'a stream line was longer than the limit')
      return 'ended'
    }
    if (out === '') return 'nothing'
    c.enqueue(encoder.encode(out))
    return 'emitted'
  }

  const stream = new ReadableStream<Uint8Array>({
    async pull(c) {
      // A pull must write something or close the stream. A pull that does neither is not called again.
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>
        // The idle limit runs only while the gateway waits for the provider. A caller that reads
        // slowly does not trip it.
        armIdle()
        try {
          chunk = await reader.read()
        } catch (e) {
          clearTimeout(timer)
          if (!settled) failUpstream(c, describe(e))
          return
        }
        clearTimeout(timer)
        if (settled) return // cancel() ran while this read was waiting
        if (chunk.done) {
          if (idleHit) { failUpstream(c, `no data from the provider for ${o.idleTimeoutMs} ms`); return }
          if (feed(c, decoder.decode(), true) === 'ended') return
          c.close()
          settle('complete')
          return
        }
        if (feed(c, decoder.decode(chunk.value, { stream: true }), false) !== 'nothing') return
      }
    },
    async cancel(reason) {
      settle('client_gone')
      await reader.cancel(reason).catch(() => {})
    },
  })
  return { stream, done }
}

/** Line handler for OpenAI-format streams: passes lines through, reads `usage`, and stops on an `error` object. */
export function openAIStreamReader(reportedCost?: (usage: Record<string, unknown>) => number | null): { onLine: (line: string) => LineResult; usage: () => Usage } {
  let rawUsage: unknown
  return {
    usage: () => readUsage(rawUsage, reportedCost),
    onLine(line) {
      const out = line + '\n'
      if (!line.startsWith('data:')) return { out }
      const data = line.slice(5).trim()
      if (data === '' || data === '[DONE]') return { out }
      let obj: unknown
      try { obj = JSON.parse(data) } catch { return { out } }
      if (typeof obj !== 'object' || obj === null) return { out }
      const event = obj as { usage?: unknown; error?: unknown }
      if (event.error !== undefined && event.error !== null) {
        const message = (event.error as { message?: unknown }).message
        return { error: typeof message === 'string' ? message : JSON.stringify(event.error) }
      }
      if (event.usage) rawUsage = event.usage
      return { out }
    },
  }
}
