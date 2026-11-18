import { EmailError } from './types'

// A provider that does not answer in 15 s is treated as down. Alert checks run every 5 minutes,
// so a stuck send must not block the next run for long.
export const SEND_TIMEOUT_MS = 15_000

/**
 * POSTs one request and throws EmailError on any failure.
 * The error text is `HTTP <status>` or `network error`. The answer body and the cause are dropped
 * because they can echo the credential.
 */
export async function postForEmail(
  fetchFn: typeof fetch, url: string, headers: Record<string, string>, body: string
): Promise<void> {
  let res: Response
  try {
    res = await fetchFn(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })
  } catch {
    throw new EmailError('network error')
  }
  if (!res.ok) throw new EmailError(`HTTP ${res.status}`)
}
