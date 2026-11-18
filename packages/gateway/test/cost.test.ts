import { expect, test } from 'vitest'
import { costOf, readUsage } from '../src/cost'

const price = { input_price: 1, output_price: 5, cached_input_price: 0.1 }

test('reads OpenAI-format usage with cached tokens and reported cost', () => {
  expect(readUsage({ prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 20 }, cost: 0.00021 }))
    .toEqual({ inputTokens: 120, outputTokens: 30, cachedTokens: 20, reportedCostUsd: 0.00021 })
})
test('missing usage reads as zeros', () => {
  expect(readUsage(undefined)).toEqual({ inputTokens: 0, outputTokens: 0, cachedTokens: 0, reportedCostUsd: null })
})
test('provider cost wins when present, including zero', () => {
  expect(costOf({ inputTokens: 1000, outputTokens: 1000, cachedTokens: 0, reportedCostUsd: 0.5 }, price)).toEqual({ costUsd: 0.5, costSource: 'provider_reported' })
  expect(costOf({ inputTokens: 1000, outputTokens: 1000, cachedTokens: 0, reportedCostUsd: 0 }, price)).toEqual({ costUsd: 0, costSource: 'provider_reported' })
})
test('computed cost: uncached input, cached input, output, per million tokens', () => {
  // (1,000,000 - 200,000) * $1 + 200,000 * $0.10 + 100,000 * $5, all per million = 0.8 + 0.02 + 0.5
  const c = costOf({ inputTokens: 1_000_000, outputTokens: 100_000, cachedTokens: 200_000, reportedCostUsd: null }, price)
  expect(c.costSource).toBe('computed')
  expect(c.costUsd).toBeCloseTo(1.32, 10)
})
test('no cached price: cached tokens cost the input price', () => {
  const c = costOf({ inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 500_000, reportedCostUsd: null }, { ...price, cached_input_price: null })
  expect(c.costUsd).toBeCloseTo(1, 10)
})
test('a token count that is fractional, huge, negative or not a number reads as 0; a normal count is unchanged', () => {
  const read = (n: unknown) => readUsage({ prompt_tokens: n, completion_tokens: n, prompt_tokens_details: { cached_tokens: n } })
  for (const bad of [1.5, 1e308, -1, Number.NaN, Infinity, '12', 2 ** 53]) {
    expect(read(bad)).toMatchObject({ inputTokens: 0, outputTokens: 0, cachedTokens: 0 })
  }
  expect(read(1234)).toMatchObject({ inputTokens: 1234, outputTokens: 1234, cachedTokens: 1234 })
})
test('a reported cost that is negative, infinite or NaN is ignored', () => {
  for (const bad of [-0.1, Infinity, Number.NaN]) expect(readUsage({ cost: bad }).reportedCostUsd).toBeNull()
})
test('a bad catalog price gives cost 0, computed', () => {
  const c = costOf({ inputTokens: 100, outputTokens: 100, cachedTokens: 0, reportedCostUsd: null }, { ...price, input_price: Number.NaN })
  expect(c).toEqual({ costUsd: 0, costSource: 'computed' })
})
