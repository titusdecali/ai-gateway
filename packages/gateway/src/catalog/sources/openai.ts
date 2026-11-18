import { getJson, record, SourceError, type CatalogSource } from './types'

// OpenAI's model list has ids only: no prices, no context window, no model kind. Embedding and audio
// models are listed too. They get no price, so they stay unroutable.
export const openaiSource: CatalogSource = {
  provider: 'openai',
  async list(apiKey, fetchFn) {
    const data = record(await getJson(fetchFn, 'https://api.openai.com/v1/models', { authorization: `Bearer ${apiKey}` })).data
    if (!Array.isArray(data)) throw new SourceError('the answer has no model list')
    return data.map(record).filter((m) => typeof m.id === 'string' && m.id !== '').map((m) => ({
      providerModelId: m.id as string, contextWindow: null, inputPrice: null, outputPrice: null, cachedInputPrice: null, modalities: ['text'],
    }))
  },
}
