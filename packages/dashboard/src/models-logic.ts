// Models page logic: the catalog list, and the forms that edit a model, a tier, and the thresholds.
// Each form turns what was typed into the request body, or says which field is wrong.
import type { SyncReport } from './api'
import { t } from './i18n'

/** True when a model list update failed because the provider refused the key (HTTP 401 or 403). */
export const isKeyRejected = (error: string | null | undefined): boolean => !!error && (error.includes('401') || error.includes('403'))

/** The providers whose last model list update failed with a refused key, sorted. */
export function rejectedProviders(report: SyncReport | null | undefined): string[] {
  return Object.entries(report?.providers ?? {}).filter(([, p]) => p.ok === false && isKeyRejected(p.error)).map(([id]) => id).sort()
}

/** "A", "A and B", "A, B and C". */
export function listText(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return t('{list} and {last}', { list: items.slice(0, -1).join(', '), last: items[items.length - 1]! })
}

export interface CatalogRow {
  id: string
  provider: string
  providerModelId: string
  status: 'active' | 'pending' | 'retired' | string
  contextWindow: number | null
  inputPrice: number
  outputPrice: number
  cachedInputPrice: number | null
  isFree: boolean
  quality: number
  speed: number
  qualitySource: 'admin' | 'feed' | 'estimated' | string
  speedSource: 'admin' | 'feed' | 'estimated' | string
  priceSource: 'provider' | 'openrouter' | 'admin' | 'none' | string
  firstSeen: number
  blockedByCap: boolean
}

export interface CatalogFilter { status: string; provider: string; q: string }

export const pendingCount = (rows: CatalogRow[]) => rows.filter((r) => r.status === 'pending').length

/** The rows in the current view. An empty status or provider means all. */
export function filterCatalog(rows: CatalogRow[], f: CatalogFilter): CatalogRow[] {
  const q = f.q.trim().toLowerCase()
  return rows.filter((r) => (!f.status || r.status === f.status) && (!f.provider || r.provider === f.provider) && (!q || r.id.toLowerCase().includes(q)))
}

/** A price in USD per million tokens: a number, 0 or more. */
function price(text: string): number | null {
  const v = text.trim()
  if (!/^\d+(\.\d+)?$/.test(v)) return null
  return Number(v)
}

export type PriceRequest =
  | { ok: true; body: { inputPrice: number; outputPrice: number; cachedInputPrice: number | null }; warning: string | null }
  | { ok: false; errors: Partial<Record<'input' | 'output' | 'cached', string>> }

export const FREE_WARNING = 'Both prices are 0. This model will count as free and its calls are not charged.'
const PRICE_ERROR = 'Use a number from 0 up, in US dollars per million tokens.'

export function priceRequest(f: { input: string; output: string; cached: string }): PriceRequest {
  const errors: Partial<Record<'input' | 'output' | 'cached', string>> = {}
  const input = price(f.input)
  const output = price(f.output)
  const cached = f.cached.trim() === '' ? null : price(f.cached)
  if (input === null) errors.input = t(PRICE_ERROR)
  if (output === null) errors.output = t(PRICE_ERROR)
  if (f.cached.trim() !== '' && cached === null) errors.cached = t('Use a number from 0 up, or leave it empty.')
  if (input === null || output === null || Object.keys(errors).length > 0) return { ok: false, errors }
  return { ok: true, body: { inputPrice: input, outputPrice: output, cachedInputPrice: cached }, warning: input === 0 && output === 0 ? t(FREE_WARNING) : null }
}

/** The gateway's own limit: a tier holds this many fallback models. */
export const MAX_FALLBACKS = 2

export type TierSettingRequest =
  | { ok: true; body: { namespace: string; tier: string; pinnedModel: string | null; fallbackModels: string[] } }
  | { ok: false; error: string }

export function tierSettingRequest(f: { namespace: string; tier: string; pinned: string | null; fallbacks: string[] }): TierSettingRequest {
  // The pin is not repeated in the fallbacks, and no model is listed twice.
  const fallbackModels = [...new Set(f.fallbacks)].filter((id) => id !== f.pinned)
  if (fallbackModels.length > MAX_FALLBACKS) return { ok: false, error: t('A model choice has at most {n} backup models.', { n: MAX_FALLBACKS }) }
  return { ok: true, body: { namespace: f.namespace, tier: f.tier, pinnedModel: f.pinned, fallbackModels } }
}

export interface Thresholds { fastCheapMinSpeed: number; fastSmartMinSpeed: number; fastSmartMinQuality: number }
export type ThresholdsRequest = { ok: true; body: Thresholds } | { ok: false; errors: Partial<Record<keyof Thresholds, string>> }

export function thresholdsRequest(f: Record<keyof Thresholds, string>): ThresholdsRequest {
  const errors: Partial<Record<keyof Thresholds, string>> = {}
  const body = {} as Thresholds
  for (const key of ['fastCheapMinSpeed', 'fastSmartMinSpeed', 'fastSmartMinQuality'] as const) {
    const text = f[key].trim()
    const n = /^\d+(\.\d+)?$/.test(text) ? Number(text) : NaN
    if (!(n >= 0 && n <= 100)) errors[key] = t('Use a number from 0 to 100.')
    else body[key] = n
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, body }
}

/** A model id in pieces that may break after each slash, so a long id wraps there and not in the middle of a word. Rendered with <wbr>, so copying the id copies it whole. */
export const idParts = (id: string): string[] => id.split(/(?<=\/)/)

/** What each tier is for, in the words the gateway's routing uses. Shown on the Tiers tab and
 * wherever else a tier is picked (the new-token form), so a tier reads the same everywhere. */
export const TIER_NOTE: Record<string, string> = {
  free: 'Free models only',
  cheapest: 'Lowest price first',
  'fast-cheap': 'Fast, and the cheapest of those',
  'fast-smart': 'Fast, and the best of those',
  smartest: 'Highest quality first',
}

/** The name a person sees for a tier id. Shown wherever a tier id would otherwise appear as a raw
 * code: the Tiers table, the new-token form, grants, filters, and log details. */
export const TIER_NAMES: Record<string, string> = {
  free: 'Free',
  cheapest: 'Cheapest',
  'fast-cheap': 'Fast and cheap',
  'fast-smart': 'Fast and smart',
  smartest: 'Smartest',
}

/** The tier id's display name, translated. An id the gateway does not know shows as it is. */
export function tierName(tier: string): string {
  return t(TIER_NAMES[tier] ?? tier)
}
