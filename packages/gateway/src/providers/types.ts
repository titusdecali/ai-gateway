import type { Usage } from '../cost'

export interface ProviderRequest {
  model: string
  messages: { role: string; content: unknown }[]
  maxOutputTokens: number | null
  temperature: number | null
  stream: boolean
  passthrough: Record<string, unknown>
  timeouts: {
    /** Non-streamed call: the longest wait for the whole answer. */
    totalMs: number
    /** Streamed call: the longest wait for the provider to start answering. */
    firstByteMs: number
    /** Streamed call: the longest gap between two chunks. */
    idleMs: number
  }
}

/**
 * How a stream ended. `complete`: the provider closed it. `client_gone`: the caller stopped reading.
 * `upstream_failed`: the provider sent an error, stalled, or the connection broke. `detail` is the
 * provider's own text. It goes to the log row only.
 */
export interface StreamEnd { usage: Usage; end: 'complete' | 'client_gone' | 'upstream_failed'; detail?: string }

export type ProviderResult =
  | { kind: 'json'; json: Record<string, unknown>; text: string; finishReason: string | null; usage: Usage }
  | { kind: 'stream'; body: ReadableStream<Uint8Array>; done: Promise<StreamEnd> }

export interface ProviderAdapter {
  id: string
  call(req: ProviderRequest, apiKey: string, fetchFn: typeof fetch): Promise<ProviderResult>
}

export class ProviderError extends Error {
  /** True for 5xx, 429, timeouts, and adapter refusals: the cases where the gateway tries the next model. */
  readonly retryable: boolean
  /**
   * True when the provider returned HTTP 200 but the answer could not be used,
   * so the provider may have billed the call.
   */
  readonly answered: boolean
  /**
   * True when the gateway's own adapter refused the request before any network call, because the
   * adapter cannot translate it. Nothing was sent, and another model may be able to serve it.
   */
  readonly unsupported: boolean
  constructor(readonly status: number, readonly detail: string, answered = false, unsupported = false) {
    super(`provider returned ${status || 'no response'}`)
    this.name = 'ProviderError'
    this.answered = answered
    this.unsupported = unsupported
    this.retryable = unsupported || status === 0 || status === 429 || status >= 500
  }
}
