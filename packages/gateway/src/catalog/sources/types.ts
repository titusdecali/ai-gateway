export interface SourceModel {
  providerModelId: string
  contextWindow: number | null
  /** USD per 1,000,000 tokens. null when the provider lists no price. */
  inputPrice: number | null
  outputPrice: number | null
  cachedInputPrice: number | null
  modalities: string[]
}
export interface CatalogSource {
  provider: string
  /** Lists the provider's models. Throws SourceError on any failure. */
  list(apiKey: string, fetchFn: typeof fetch): Promise<SourceModel[]>
}
/** `message` never holds a key and is safe to store. */
export class SourceError extends Error { constructor(message: string) { super(message); this.name = 'SourceError' } }

// Longest wait for one model-list page.
const LIST_TIMEOUT_MS = 30_000
// No provider lists more than a few thousand models. 20 pages of 1000 stops a paging loop that never ends.
export const MAX_PAGES = 20

export const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {})
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
export const positiveInt = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)

/** GETs a JSON document. The error message holds the status only, never the body, which can repeat the key. */
export async function getJson(fetchFn: typeof fetch, url: string, headers: Record<string, string>): Promise<unknown> {
  let res: Response
  try {
    res = await fetchFn(url, { headers, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) })
  } catch (e) {
    throw new SourceError(`network error: ${e instanceof Error ? e.name : 'unknown'}`)
  }
  if (!res.ok) throw new SourceError(`HTTP ${res.status}`)
  try { return await res.json() } catch { throw new SourceError('the answer was not JSON') }
}
