import { openRouterCost } from '../cost'
import { anthropic } from './anthropic'
import { openAICompatible } from './openai-compatible'
import type { ProviderAdapter } from './types'

// Field choices come from each provider's docs, read 2026-11-18. See docs/superpowers/research/2026-11-18-provider-apis.md.
export const PROVIDERS: Record<string, ProviderAdapter> = {
  // OpenRouter sends usage in every stream. Its docs say stream_options has no effect.
  openrouter: openAICompatible({ id: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', maxTokensField: 'max_completion_tokens', streamUsageOption: false, reportedCost: openRouterCost }),
  openai: openAICompatible({ id: 'openai', baseUrl: 'https://api.openai.com/v1', maxTokensField: 'max_completion_tokens', streamUsageOption: true }),
  // ZenMux returns no cost with the answer. Its docs say cost is ready 3 to 5 minutes later, so cost is computed.
  zenmux: openAICompatible({ id: 'zenmux', baseUrl: 'https://zenmux.ai/api/v1', maxTokensField: 'max_completion_tokens', streamUsageOption: true }),
  // Google's docs do not say which output limit field its OpenAI-format endpoint accepts. max_tokens is the older name.
  google: openAICompatible({ id: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', maxTokensField: 'max_tokens', streamUsageOption: true }),
  // Anthropic has its own request format. See providers/anthropic.ts.
  anthropic,
}
