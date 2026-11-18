import type { Usage } from '../cost'

export interface ProviderRequest {
  model: string
  messages: { role: string; content: unknown }[]
  maxOutputTokens: number | null
  temperature: number | null
  stream: boolean
  passthrough: Record<string, unknown>
  timeoutMs: number
}

export type ProviderResult =
  | { kind: 'json'; json: Record<string, unknown>; text: string; finishReason: string | null; usage: Usage }
  | { kind: 'stream'; body: ReadableStream<Uint8Array>; done: Promise<{ usage: Usage; aborted: boolean }> }

export interface ProviderAdapter {
  id: string
  call(req: ProviderRequest, apiKey: string, fetchFn: typeof fetch): Promise<ProviderResult>
}

export class ProviderError extends Error {
  /** True for 5xx, 429, and timeouts: the cases where the gateway tries the next model. */
  readonly retryable: boolean
  /**
   * True when the provider returned HTTP 200 but the answer could not be used,
   * so the provider may have billed the call.
   */
  readonly answered: boolean
  constructor(readonly status: number, readonly detail: string, answered = false) {
    super(`provider returned ${status || 'no response'}`)
    this.name = 'ProviderError'
    this.answered = answered
    this.retryable = status === 0 || status === 429 || status >= 500
  }
}
