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
  /** Called once when the provider closes the stream cleanly, after the last line. May add final output or report an error. */
  onEnd?: () => LineResult
}

/** Sent to the caller in place of any provider error. Provider error text can hold request details. */
export const SAFE_STREAM_ERROR =
  'data: {"error":{"code":"provider_error","message":"The provider failed during the stream."}}\n\ndata: [DONE]\n\n'

// Longest line, counted in characters (about 8 MB for ASCII text). One line holds one event.
// This size allows an inline image in one event and stops a provider that never sends a
// line end from filling memory.
const MAX_LINE_CHARS = 8 * 1024 * 1024

const LINE_END = /\r\n|\n|\r/g

const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reportedCostUsd: null }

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
  // Where the next search for a line end starts. Text before it was already searched.
  let searchFrom = 0
  let settled = false
  let idleHit = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let finish!: (v: StreamEnd) => void
  const done = new Promise<StreamEnd>((r) => { finish = r })

  const settle = (end: StreamEnd['end'], detail?: string) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    let usage = ZERO_USAGE
    try { usage = o.usage() } catch { /* a failing usage reader must not stop `done` from resolving */ }
    finish(detail === undefined ? { usage, end } : { usage, end, detail: detail.slice(0, ERROR_DETAIL_MAX) })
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
      LINE_END.lastIndex = searchFrom
      const m = LINE_END.exec(buffer)
      let line: string
      // A "\r" at the very end may be the first half of "\r\n". Wait for the next chunk.
      if (m && !(m[0] === '\r' && m.index === buffer.length - 1 && !flush)) {
        line = buffer.slice(0, m.index)
        buffer = buffer.slice(m.index + m[0].length)
        searchFrom = 0
      } else if (flush && buffer !== '') {
        line = buffer
        buffer = ''
        searchFrom = 0
      } else {
        // Go back one character so a held "\r" can still join a "\n" in the next chunk.
        searchFrom = Math.max(0, buffer.length - 1)
        break
      }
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
          let fed
          try { fed = feed(c, decoder.decode(), true) } catch (e) { if (!settled) failUpstream(c, describe(e)); return }
          if (fed === 'ended') return
          if (o.onEnd) {
            let r: LineResult
            try { r = o.onEnd() } catch (e) { if (!settled) failUpstream(c, describe(e)); return }
            if ('error' in r) { failUpstream(c, r.error); return }
            if (r.out !== '') c.enqueue(encoder.encode(r.out))
          }
          c.close()
          settle('complete')
          return
        }
        let fed
        try { fed = feed(c, decoder.decode(chunk.value, { stream: true }), false) } catch (e) { if (!settled) failUpstream(c, describe(e)); return }
        if (fed !== 'nothing') return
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
      // A falsy `error` (false, 0, "", null) is not an error.
      if (event.error) {
        if (typeof event.error === 'string') return { error: event.error }
        const message = (event.error as { message?: unknown }).message
        return { error: typeof message === 'string' ? message : JSON.stringify(event.error) }
      }
      if (event.usage) rawUsage = event.usage
      return { out }
    },
  }
}
