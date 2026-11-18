import { expect, test } from 'vitest'
import { blendedPrice, rankForTier } from '../src/catalog/tiers'
import type { CatalogModelRow } from '../src/db/types'

const m = (id: string, inP: number, outP: number, quality: number, speed: number): CatalogModelRow => ({
  id, provider: 'openrouter', provider_model_id: id, context_window: 100000,
  input_price: inP, output_price: outP, cached_input_price: null, modalities: '["text"]',
  is_free: inP === 0 && outP === 0 ? 1 : 0, first_seen: 0, status: 'active', quality, speed, quality_source: 'estimated', speed_source: 'estimated', price_source: 'provider',
})
const models = [
  m('free-weak', 0, 0, 40, 80),
  m('free-good', 0, 0, 62, 50),
  m('cheap-fast', 0.1, 0.4, 60, 90),
  m('mid', 1, 5, 80, 65),
  m('mid-slow', 0.5, 2, 85, 30),
  m('top', 5, 25, 97, 40),
]
const ids = (t: Parameters<typeof rankForTier>[1]) => rankForTier(models, t).map((x) => x.id)

test('blended price uses a 3:1 input to output ratio', () => {
  expect(blendedPrice({ input_price: 1, output_price: 5 })).toBe(2)
})
test('free: free models only, highest quality first', () => { expect(ids('free')).toEqual(['free-good', 'free-weak']) })
test('free: empty when there are no free models', () => { expect(rankForTier(models.filter((x) => !x.is_free), 'free')).toEqual([]) })
test('cheapest: lowest blended price, free models count, quality breaks ties', () => {
  expect(ids('cheapest').slice(0, 3)).toEqual(['free-good', 'free-weak', 'cheap-fast'])
})
test('fast-cheap: speed >= 70, then lowest blended price', () => { expect(ids('fast-cheap')).toEqual(['free-weak', 'cheap-fast']) })
test('fast-smart: speed >= 60 and quality >= 75, then highest quality', () => { expect(ids('fast-smart')).toEqual(['mid']) })
test('smartest: highest quality, price ignored', () => { expect(ids('smartest')[0]).toBe('top') })
test('thresholds can be changed', () => {
  expect(rankForTier(models, 'fast-smart', { fastCheapMinSpeed: 70, fastSmartMinSpeed: 30, fastSmartMinQuality: 75 }).map((x) => x.id)).toEqual(['top', 'mid-slow', 'mid'])
})
test('ranking does not change the input array', () => {
  const before = models.map((x) => x.id)
  rankForTier(models, 'smartest')
  rankForTier(models, 'cheapest')
  expect(models.map((x) => x.id)).toEqual(before)
})
test('equal quality and price: id order decides, for both input orders', () => {
  const a = m('a-model', 1, 5, 70, 80)
  const b = m('B-model', 1, 5, 70, 80)
  // Code-unit order puts "B" before "a". Locale order would put "a" first.
  for (const input of [[a, b], [b, a]]) {
    expect(rankForTier(input, 'smartest').map((x) => x.id)).toEqual(['B-model', 'a-model'])
    expect(rankForTier(input, 'cheapest').map((x) => x.id)).toEqual(['B-model', 'a-model'])
  }
})
