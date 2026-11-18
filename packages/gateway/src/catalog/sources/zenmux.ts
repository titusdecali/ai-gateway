import { getJson, positiveInt, record, SourceError, strings, type CatalogSource } from './types'

/**
 * ZenMux lists each price as tiers by prompt size. The catalog holds one price per model, so this
 * takes the tier that starts at 0 tokens, in USD per million tokens. Larger prompts cost more than
 * the catalog says. Returns null when no such tier exists.
 */
function basePrice(tiers: unknown): number | null {
  if (!Array.isArray(tiers)) return null
  for (const t of tiers) {
    const tier = record(t)
    if (tier.unit !== 'perMTokens' || tier.currency !== 'USD') continue
    const bound = record(record(tier.conditions).prompt_tokens)
    const from = bound.gte ?? bound.gt ?? 0
    if (from !== 0 && from !== null) continue
    if (typeof tier.value === 'number' && Number.isFinite(tier.value) && tier.value >= 0) return tier.value
  }
  return null
}

export const zenmuxSource: CatalogSource = {
  provider: 'zenmux',
  async list(apiKey, fetchFn) {
    const data = record(await getJson(fetchFn, 'https://zenmux.ai/api/v1/models', { authorization: `Bearer ${apiKey}` })).data
    if (!Array.isArray(data)) throw new SourceError('the answer has no model list')
    return data.map(record).filter((m) => typeof m.id === 'string' && m.id !== '').map((m) => {
      const pricings = record(m.pricings)
      const modalities = strings(m.input_modalities)
      return {
        providerModelId: m.id as string, contextWindow: positiveInt(m.context_length),
        inputPrice: basePrice(pricings.prompt), outputPrice: basePrice(pricings.completion), cachedInputPrice: basePrice(pricings.input_cache_read),
        modalities: modalities.length > 0 ? modalities : ['text'],
      }
    })
  },
}
