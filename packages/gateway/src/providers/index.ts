import { openAICompatible } from './openai-compatible'
import type { ProviderAdapter } from './types'

// Plan 2 adds ZenMux, Google AI Studio, and Anthropic after a check of each one's current docs.
export const PROVIDERS: Record<string, ProviderAdapter> = {
  openrouter: openAICompatible({ id: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' }),
  openai: openAICompatible({ id: 'openai', baseUrl: 'https://api.openai.com/v1' }),
}
