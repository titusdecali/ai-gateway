import { getJson, record, SourceError } from './sources/types'
import { blendedPrice } from './tiers'

// Default scores from price, used until a feed or an admin gives a better number. They are marked
// "estimated" wherever they are shown. The rule is rough: a model that costs more is usually
// stronger and slower. Each row: models with a blended price below `below` (USD per million tokens).
const BANDS: { below: number; quality: number; speed: number }[] = [
  { below: 0.5, quality: 50, speed: 85 },
  { below: 2, quality: 60, speed: 75 },
  { below: 6, quality: 72, speed: 65 },
  { below: 20, quality: 82, speed: 50 },
  { below: Infinity, quality: 90, speed: 35 },
]
// Free models are often small, or rate-limited copies of paid models.
const FREE_SCORES = { quality: 40, speed: 60 }

export function estimateScores(m: { input_price: number; output_price: number; is_free: number }): { quality: number; speed: number } {
  if (m.is_free === 1) return FREE_SCORES
  const price = blendedPrice(m)
  // A price that is not a number matches no band, so it falls to the lowest paid band.
  const band = BANDS.find((b) => price < b.below) ?? BANDS[0]!
  return { quality: band.quality, speed: band.speed }
}

export interface ScoreFeed {
  id: string
  /** Shown next to every score that came from this feed. */
  attribution: string
  /** Quality scores from 0 to 100, keyed by OpenRouter-style model id ("openai/gpt-5"). Throws SourceError. */
  fetch(apiKey: string, fetchFn: typeof fetch): Promise<Map<string, number>>
}

/**
 * The id a feed uses for a catalog model. OpenRouter and ZenMux ids already have the form
 * "<maker>/<model>". A model bought from its maker directly gets the maker's name in front.
 * A ":free" ending names the same model at a different price.
 */
export function feedKeyFor(m: { provider: string; provider_model_id: string }): string {
  const id = m.provider_model_id.replace(/:free$/, '')
  return m.provider === 'openrouter' || m.provider === 'zenmux' ? id : `${m.provider}/${id}`
}

/**
 * Artificial Analysis intelligence index, as relayed by OpenRouter's /benchmarks endpoint.
 * Needs an OpenRouter key. The index is "higher is better"; its docs state no upper limit, so
 * values are clamped to 0..100. Off by default: see "Choices made in this plan", number 5.
 */
export const openRouterBenchmarks: ScoreFeed = {
  id: 'openrouter-benchmarks',
  attribution: 'Source: Artificial Analysis (artificialanalysis.ai) via OpenRouter',
  async fetch(apiKey, fetchFn) {
    const doc = record(await getJson(fetchFn, 'https://openrouter.ai/api/v1/benchmarks?source=artificial-analysis', { authorization: `Bearer ${apiKey}` }))
    if (!Array.isArray(doc.data)) throw new SourceError('the answer has no benchmark list')
    const scores = new Map<string, number>()
    for (const item of doc.data.map(record)) {
      if (item.source !== 'artificial-analysis' || typeof item.model_permaslug !== 'string') continue
      const index = item.intelligence_index
      if (typeof index !== 'number' || !Number.isFinite(index)) continue
      scores.set(item.model_permaslug, Math.min(100, Math.max(0, index)))
    }
    return scores
  },
}

export const SCORE_FEEDS: Record<string, ScoreFeed> = { 'openrouter-benchmarks': openRouterBenchmarks }
