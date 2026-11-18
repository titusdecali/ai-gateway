import { getJson, MAX_PAGES, positiveInt, record, SourceError, type CatalogSource, type SourceModel } from './types'

// Same API version as providers/anthropic.ts.
const API_VERSION = '2026-10-21'

export const anthropicSource: CatalogSource = {
  provider: 'anthropic',
  async list(apiKey, fetchFn) {
    const models: SourceModel[] = []
    let after: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = `https://api.anthropic.com/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`
      const doc = record(await getJson(fetchFn, url, { 'x-api-key': apiKey, 'anthropic-version': API_VERSION }))
      if (!Array.isArray(doc.data)) throw new SourceError('the answer has no model list')
      for (const m of doc.data.map(record)) {
        if (typeof m.id !== 'string' || m.id === '') continue
        models.push({ providerModelId: m.id, contextWindow: positiveInt(m.max_input_tokens), inputPrice: null, outputPrice: null, cachedInputPrice: null, modalities: ['text'] })
      }
      if (doc.has_more !== true || typeof doc.last_id !== 'string') return models
      after = doc.last_id
    }
    throw new SourceError(`more than ${MAX_PAGES} pages`)
  },
}
