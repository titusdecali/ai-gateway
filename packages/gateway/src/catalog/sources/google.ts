import { getJson, MAX_PAGES, positiveInt, record, SourceError, strings, type CatalogSource, type SourceModel } from './types'

export const googleSource: CatalogSource = {
  provider: 'google',
  async list(apiKey, fetchFn) {
    const models: SourceModel[] = []
    let pageToken: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`
      // The key goes in a header, not in the URL, so it cannot end up in an error message or a proxy log.
      const doc = record(await getJson(fetchFn, url, { 'x-goog-api-key': apiKey }))
      if (!Array.isArray(doc.models)) throw new SourceError('the answer has no model list')
      for (const m of doc.models.map(record)) {
        // Only models that answer chat calls. Embedding models have no generateContent method.
        if (typeof m.name !== 'string' || !strings(m.supportedGenerationMethods).includes('generateContent')) continue
        models.push({ providerModelId: m.name.replace(/^models\//, ''), contextWindow: positiveInt(m.inputTokenLimit), inputPrice: null, outputPrice: null, cachedInputPrice: null, modalities: ['text'] })
      }
      if (typeof doc.nextPageToken !== 'string' || doc.nextPageToken === '') return models
      pageToken = doc.nextPageToken
    }
    throw new SourceError(`more than ${MAX_PAGES} pages`)
  },
}
