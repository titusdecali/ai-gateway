import { anthropicSource } from './anthropic'
import { googleSource } from './google'
import { openaiSource } from './openai'
import { openrouterSource } from './openrouter'
import type { CatalogSource } from './types'
import { zenmuxSource } from './zenmux'

/** One model-list source per provider, keyed by the same id as PROVIDERS. */
export const SOURCES: Record<string, CatalogSource> = {
  openrouter: openrouterSource, zenmux: zenmuxSource, openai: openaiSource, anthropic: anthropicSource, google: googleSource,
}
