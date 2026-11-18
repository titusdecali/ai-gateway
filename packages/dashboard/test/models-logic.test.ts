import { describe, expect, it } from 'vitest'
import { filterCatalog, pendingCount, priceRequest, thresholdsRequest, tierSettingRequest, type CatalogRow } from '../src/models-logic'

const row = (id: string, over: Partial<CatalogRow> = {}): CatalogRow => ({
  id, provider: id.split('/')[0]!, providerModelId: id.split('/').slice(1).join('/'), status: 'active', contextWindow: 128000,
  inputPrice: 1, outputPrice: 4, cachedInputPrice: null, isFree: false, quality: 70, speed: 70, qualitySource: 'estimated', speedSource: 'estimated',
  priceSource: 'provider', firstSeen: 0, blockedByCap: false, ...over,
})
const rows = [
  row('openai/gpt-4.1'), row('openai/gpt-4.1-mini', { status: 'pending' }), row('anthropic/claude-haiku-4-5'),
  row('anthropic/claude-sonnet-4-5', { status: 'pending' }), row('openai/old', { status: 'retired' }),
]

describe('catalog list', () => {
  it('counts the models that wait for approval', () => expect(pendingCount(rows)).toBe(2))
  it('filters by status and provider and text, and the count follows the view', () => {
    expect(filterCatalog(rows, { status: 'pending', provider: '', q: '' }).map((r) => r.id)).toEqual(['openai/gpt-4.1-mini', 'anthropic/claude-sonnet-4-5'])
    expect(filterCatalog(rows, { status: '', provider: 'anthropic', q: '' })).toHaveLength(2)
    expect(filterCatalog(rows, { status: 'pending', provider: 'openai', q: 'MINI' }).map((r) => r.id)).toEqual(['openai/gpt-4.1-mini'])
    expect(filterCatalog(rows, { status: '', provider: '', q: '' })).toHaveLength(5)
  })
})

describe('priceRequest', () => {
  it('builds the body, with an empty cached price as null', () => {
    expect(priceRequest({ input: '1.25', output: '10', cached: '' })).toEqual({ ok: true, body: { inputPrice: 1.25, outputPrice: 10, cachedInputPrice: null }, warning: null })
    expect(priceRequest({ input: '1', output: '2', cached: '0.1' })).toMatchObject({ ok: true, body: { cachedInputPrice: 0.1 } })
  })
  it('warns before saving when both prices are 0', () => {
    const r = priceRequest({ input: '0', output: '0', cached: '' })
    expect(r.ok && r.warning).toMatch(/free/)
  })
  it('refuses a price that is not a number from 0 up', () => {
    const r = priceRequest({ input: '-1', output: 'x', cached: '' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['input', 'output'])
  })
})

describe('tierSettingRequest', () => {
  it('builds the body, drops the pin from the fallbacks, and drops repeats', () => {
    expect(tierSettingRequest({ namespace: '*', tier: 'fast-cheap', pinned: 'a', fallbacks: ['a', 'b', 'b'] })).toEqual({
      ok: true, body: { namespace: '*', tier: 'fast-cheap', pinnedModel: 'a', fallbackModels: ['b'] },
    })
  })
  it('an empty pin is no pin', () => {
    expect(tierSettingRequest({ namespace: '*', tier: 'cheapest', pinned: null, fallbacks: [] })).toMatchObject({ ok: true, body: { pinnedModel: null, fallbackModels: [] } })
  })
  it('allows two fallbacks at most', () => {
    const r = tierSettingRequest({ namespace: '*', tier: 'cheapest', pinned: null, fallbacks: ['a', 'b', 'c'] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/2/)
  })
})

describe('thresholdsRequest', () => {
  it('reads three numbers from 0 to 100', () => {
    expect(thresholdsRequest({ fastCheapMinSpeed: '60', fastSmartMinSpeed: '70', fastSmartMinQuality: '80' })).toEqual({
      ok: true, body: { fastCheapMinSpeed: 60, fastSmartMinSpeed: 70, fastSmartMinQuality: 80 },
    })
  })
  it('names each field that is wrong', () => {
    const r = thresholdsRequest({ fastCheapMinSpeed: '101', fastSmartMinSpeed: '', fastSmartMinQuality: '5' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['fastCheapMinSpeed', 'fastSmartMinSpeed'])
  })
})
