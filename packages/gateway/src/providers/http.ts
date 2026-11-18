import { ProviderError } from './types'

// Longest provider error text kept in a log row. 500 characters is enough to read
// a provider's error message and small enough to keep log rows short.
export const ERROR_DETAIL_MAX = 500

// Status used when the provider answered, but the answer is not usable.
export const UNUSABLE_ANSWER_STATUS = 502

/** Turns a thrown value from fetch or a body read into a status-0 ProviderError. */
export function networkError(e: unknown): ProviderError {
  const detail = e instanceof Error ? `${e.name}: ${e.message}` : 'network failure'
  return new ProviderError(0, detail.slice(0, ERROR_DETAIL_MAX))
}

/**
 * Calls fetch with a time limit. `stop()` ends the limit. The caller runs `stop()` once the body has
 * been read (non-streamed) or once the headers have arrived (streamed, where the idle limit takes over).
 * Until then the limit also covers reading the body.
 */
export async function timedFetch(fetchFn: typeof fetch, url: string, init: RequestInit, ms: number): Promise<{ res: Response; stop: () => void }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException(`no answer within ${ms} ms`, 'TimeoutError')), ms)
  const stop = () => clearTimeout(timer)
  try {
    return { res: await fetchFn(url, { ...init, signal: controller.signal }), stop }
  } catch (e) {
    stop()
    throw networkError(e)
  }
}

/** Reads the whole body as text. A failed or timed-out read becomes a status-0 ProviderError. */
export async function readBody(res: Response): Promise<string> {
  try { return await res.text() } catch (e) { throw networkError(e) }
}
