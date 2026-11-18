import { getJson, positiveInt, record, SourceError, strings, type CatalogSource, type SourceModel } from './types'

const MODELS_URL = 'https://openrouter.ai/api/v1/models'

// OpenRouter prices are strings in USD per ONE token. The catalog stores USD per 1,000,000 tokens.
// Rounding to 6 decimals removes binary floating-point noise ("0.00000028" would become 0.27999999999999997).
const PRICE_DECIMALS = 1_000_000
function perMillion(v: unknown): number | null {
  if (typeof v !== 'string' || v.trim() === '') return null
  const n = Number(v)
  // Router models such as openrouter/auto list "-1". A negative price is not a price.
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 1_000_000 * PRICE_DECIMALS) / PRICE_DECIMALS
}

/** Reads a model list in OpenRouter's shape. The dev fake provider answers in this shape too. */
export function parseOpenRouterModels(doc: unknown): SourceModel[] {
  const data = record(doc).data
  if (!Array.isArray(data)) throw new SourceError('the answer has no model list')
  const models: SourceModel[] = []
  for (const entry of data) {
    const m = record(entry)
    const pricing = record(m.pricing)
    const inputPrice = perMillion(pricing.prompt)
    const outputPrice = perMillion(pricing.completion)
    // A model with no id or no usable price is left out. It cannot be priced, so it must not be routed.
    if (typeof m.id !== 'string' || m.id === '' || inputPrice === null || outputPrice === null) continue
    const modalities = strings(record(m.architecture).input_modalities)
    models.push({
      providerModelId: m.id, contextWindow: positiveInt(m.context_length),
      inputPrice, outputPrice, cachedInputPrice: perMillion(pricing.input_cache_read),
      modalities: modalities.length > 0 ? modalities : ['text'],
    })
  }
  return models
}

export const openrouterSource: CatalogSource = {
  provider: 'openrouter',
  async list(apiKey, fetchFn) { return parseOpenRouterModels(await getJson(fetchFn, MODELS_URL, { authorization: `Bearer ${apiKey}` })) },
}

/**
 * Prices from OpenRouter's public list, which needs no key. Used to price models of providers whose
 * own model list has no prices. Keyed by OpenRouter model id, for example "openai/gpt-5".
 */
export async function openRouterPublicPrices(fetchFn: typeof fetch): Promise<Map<string, { inputPrice: number; outputPrice: number; cachedInputPrice: number | null }>> {
  const models = parseOpenRouterModels(await getJson(fetchFn, MODELS_URL, {}))
  return new Map(models.map((m) => [m.providerModelId, { inputPrice: m.inputPrice!, outputPrice: m.outputPrice!, cachedInputPrice: m.cachedInputPrice }]))
}
