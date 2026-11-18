import type { CatalogModelRow } from './db/types'

export interface Usage { inputTokens: number; outputTokens: number; cachedTokens: number; reportedCostUsd: number | null }

// A token count must be a whole, safe integer. Anything else reads as 0, so a bad provider value cannot corrupt the cost.
const num = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0)

const cost = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/**
 * Reads the OpenAI-format `usage` object. `reportedCost` reads a cost in USD from the same object.
 * Most providers report none, so the default returns null and the cost is computed from catalog prices.
 */
export function readUsage(raw: unknown, reportedCost: (usage: Record<string, unknown>) => number | null = () => null): Usage {
  const u = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const details = (typeof u.prompt_tokens_details === 'object' && u.prompt_tokens_details !== null ? u.prompt_tokens_details : {}) as Record<string, unknown>
  return {
    inputTokens: num(u.prompt_tokens),
    outputTokens: num(u.completion_tokens),
    cachedTokens: num(details.cached_tokens),
    reportedCostUsd: reportedCost(u),
  }
}

/**
 * OpenRouter's `usage.cost` is what OpenRouter charged the account. With a bring-your-own-key call
 * (`is_byok`), the upstream provider bills its own key, and that amount is in
 * `cost_details.upstream_inference_cost`. The full cost is the sum. When the upstream amount is
 * missing, this returns null and the cost is computed from catalog prices.
 */
export function openRouterCost(u: Record<string, unknown>): number | null {
  const charged = cost(u.cost)
  if (charged === null) return null
  if (u.is_byok !== true) return charged
  const details = (typeof u.cost_details === 'object' && u.cost_details !== null ? u.cost_details : {}) as Record<string, unknown>
  const upstream = cost(details.upstream_inference_cost)
  return upstream === null ? null : charged + upstream
}

// Catalog prices are USD per 1,000,000 tokens.
const PER_MILLION = 1_000_000

export function costOf(
  usage: Usage,
  m: Pick<CatalogModelRow, 'input_price' | 'output_price' | 'cached_input_price'>,
): { costUsd: number; costSource: 'provider_reported' | 'computed' } {
  if (usage.reportedCostUsd !== null) return { costUsd: usage.reportedCostUsd, costSource: 'provider_reported' }
  const cached = Math.min(usage.cachedTokens, usage.inputTokens)
  const costUsd =
    ((usage.inputTokens - cached) * m.input_price +
      cached * (m.cached_input_price ?? m.input_price) +
      usage.outputTokens * m.output_price) / PER_MILLION
  // A bad catalog price (NaN or infinite) must not reach the log.
  if (!Number.isFinite(costUsd)) return { costUsd: 0, costSource: 'computed' }
  return { costUsd, costSource: 'computed' }
}
