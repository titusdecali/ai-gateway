import type { CatalogModelRow } from '../db/types'

export const TIERS = ['free', 'cheapest', 'fast-cheap', 'fast-smart', 'smartest'] as const
export type Tier = (typeof TIERS)[number]

export interface Thresholds { fastCheapMinSpeed: number; fastSmartMinSpeed: number; fastSmartMinQuality: number }

// Values from the brief, section 4.3. Admins can change them: see readThresholds in routing.ts.
export const DEFAULT_THRESHOLDS: Thresholds = { fastCheapMinSpeed: 70, fastSmartMinSpeed: 60, fastSmartMinQuality: 75 }

// A typical call sends about 3 input tokens for each output token (brief, section 4.3).
const INPUT_WEIGHT = 3
const OUTPUT_WEIGHT = 1

/** Price of a typical call, in USD per million tokens. */
export function blendedPrice(m: Pick<CatalogModelRow, 'input_price' | 'output_price'>): number {
  return (INPUT_WEIGHT * m.input_price + OUTPUT_WEIGHT * m.output_price) / (INPUT_WEIGHT + OUTPUT_WEIGHT)
}

// Plain code-unit order. Locale order differs between runtimes.
const compareIds = (a: CatalogModelRow, b: CatalogModelRow) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const byQuality = (a: CatalogModelRow, b: CatalogModelRow) => b.quality - a.quality || compareIds(a, b)
const byPrice = (a: CatalogModelRow, b: CatalogModelRow) => blendedPrice(a) - blendedPrice(b) || byQuality(a, b)

/** Models that fit the tier, best first. The first is the pick; the rest are fallbacks. Does not change `models`. */
export function rankForTier(models: CatalogModelRow[], tier: Tier, t: Thresholds = DEFAULT_THRESHOLDS): CatalogModelRow[] {
  switch (tier) {
    case 'free': return models.filter((m) => m.is_free === 1).sort(byQuality)
    case 'cheapest': return [...models].sort(byPrice)
    case 'fast-cheap': return models.filter((m) => m.speed >= t.fastCheapMinSpeed).sort(byPrice)
    case 'fast-smart': return models.filter((m) => m.speed >= t.fastSmartMinSpeed && m.quality >= t.fastSmartMinQuality).sort(byQuality)
    case 'smartest': return [...models].sort(byQuality)
  }
}
