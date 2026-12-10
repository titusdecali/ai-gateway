import { describe, expect, test } from 'vitest'
import {
  AdminInputError, setAutoApprove, setModelPrice, setModelScores, setModelStatus, setScoreFeed, setThresholds, setTierSetting,
} from '../src/catalog/admin'
import { readThresholds } from '../src/routing'
import { getSetting } from '../src/settings'
import { makeTestDb, model } from './helpers'

const NOW = 1_700_000_000_000

async function rejectsWith(p: Promise<unknown>, message: string) {
  const e = await p.then(() => null, (x: unknown) => x)
  expect(e).toBeInstanceOf(AdminInputError)
  expect((e as Error).message).toBe(message)
}

async function withModels(...rows: ReturnType<typeof model>[]) {
  const db = await makeTestDb()
  if (rows.length > 0) await db.insertInto('catalog_models').values(rows).execute()
  const get = (id: string) => db.selectFrom('catalog_models').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  return { db, get }
}

describe('setModelStatus', () => {
  test('known id, active', async () => {
    const { db, get } = await withModels(model('openrouter/a', { status: 'pending' }))
    await setModelStatus(db, 'openrouter/a', 'active')
    expect((await get('openrouter/a')).status).toBe('active')
  })
  test('retired is refused, because only the sync retires a model', async () => {
    const { db, get } = await withModels(model('openrouter/a'))
    await rejectsWith(
      setModelStatus(db, 'openrouter/a', 'retired' as never),
      'A model can be set to "active" or "pending". Use "pending" to stop routing to a model.',
    )
    expect((await get('openrouter/a')).status).toBe('active')
  })
  test('unknown id', async () => {
    const { db } = await withModels()
    await rejectsWith(setModelStatus(db, 'x', 'active'), 'No model with id "x".')
  })
  test('a model with no price cannot be approved', async () => {
    const { db, get } = await withModels(model('openrouter/a', { status: 'pending', price_source: 'none' }))
    await rejectsWith(setModelStatus(db, 'openrouter/a', 'active'), 'Set a price for this model before you approve it.')
    expect((await get('openrouter/a')).status).toBe('pending')
  })
})

describe('setModelScores', () => {
  test('a number sets the value and marks it admin', async () => {
    const { db, get } = await withModels(model('openrouter/a'))
    await setModelScores(db, 'openrouter/a', { quality: 88 })
    expect(await get('openrouter/a')).toMatchObject({ quality: 88, quality_source: 'admin', speed: 80, speed_source: 'estimated' })
  })
  test.each([[{ speed: 101 }], [{ quality: -1 }], [{ quality: Number.NaN }]])('%j is refused', async (input) => {
    const { db, get } = await withModels(model('openrouter/a'))
    await rejectsWith(setModelScores(db, 'openrouter/a', input), 'A score is a number from 0 to 100.')
    expect(await get('openrouter/a')).toMatchObject({ quality: 70, speed: 80 })
  })
  test('null puts the estimate back', async () => {
    const { db, get } = await withModels(model('openrouter/a', { quality: 99, quality_source: 'admin' }))
    await setModelScores(db, 'openrouter/a', { quality: null })
    expect(await get('openrouter/a')).toMatchObject({ quality: 72, quality_source: 'estimated' })
  })
  test('an empty input changes nothing', async () => {
    const { db, get } = await withModels(model('openrouter/a'))
    const before = await get('openrouter/a')
    await setModelScores(db, 'openrouter/a', {})
    expect(await get('openrouter/a')).toEqual(before)
  })
})

describe('setModelPrice', () => {
  test('sets prices on a model with none', async () => {
    const { db, get } = await withModels(model('openrouter/a', { price_source: 'none', input_price: 0, output_price: 0, cached_input_price: 0.5, status: 'pending' }))
    await setModelPrice(db, 'openrouter/a', { inputPrice: 2, outputPrice: 8 })
    expect(await get('openrouter/a')).toMatchObject({
      input_price: 2, output_price: 8, cached_input_price: null, price_source: 'admin', is_free: 0, status: 'pending',
    })
  })
  test('a cached price is stored', async () => {
    const { db, get } = await withModels(model('openrouter/a'))
    await setModelPrice(db, 'openrouter/a', { inputPrice: 2, outputPrice: 8, cachedInputPrice: 0.2 })
    expect((await get('openrouter/a')).cached_input_price).toBe(0.2)
  })
  test('0 and 0 is free', async () => {
    const { db, get } = await withModels(model('openrouter/a'))
    await setModelPrice(db, 'openrouter/a', { inputPrice: 0, outputPrice: 0 })
    expect((await get('openrouter/a')).is_free).toBe(1)
  })
  test.each([[-1], [Number.NaN], [Number.POSITIVE_INFINITY]])('price %s is refused', async (bad) => {
    const { db, get } = await withModels(model('openrouter/a'))
    await rejectsWith(setModelPrice(db, 'openrouter/a', { inputPrice: bad, outputPrice: 1 }), 'A price is a number of USD per million tokens, 0 or more.')
    await rejectsWith(setModelPrice(db, 'openrouter/a', { inputPrice: 1, outputPrice: bad }), 'A price is a number of USD per million tokens, 0 or more.')
    expect(await get('openrouter/a')).toMatchObject({ input_price: 1, output_price: 5 })
  })
})

describe('setTierSetting', () => {
  const rowsOf = (db: Awaited<ReturnType<typeof makeTestDb>>) => db.selectFrom('tier_settings').selectAll().execute()
  const base = { namespace: '*', tier: 'smartest', pinnedModel: 'openrouter/x/a', fallbackModels: ['openrouter/x/b'] }
  const two = () => withModels(model('openrouter/x/a'), model('openrouter/x/b'), model('openrouter/x/c'), model('openrouter/x/d'))

  test('saves one row, and a second call replaces it', async () => {
    const { db } = await two()
    await setTierSetting(db, base, NOW)
    let all = await rowsOf(db)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ namespace: '*', tier: 'smartest', pinned_model: 'openrouter/x/a', fallback_models: '["openrouter/x/b"]' })
    await setTierSetting(db, { ...base, pinnedModel: 'openrouter/x/c', fallbackModels: [] }, NOW + 1)
    all = await rowsOf(db)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ pinned_model: 'openrouter/x/c', fallback_models: null, updated_at: NOW + 1 })
  })
  test('a registered namespace is accepted', async () => {
    const { db } = await two()
    await db.insertInto('namespaces').values({ name: 'billing.x', created_at: NOW, log_text: 0, text_retention_days: null }).execute()
    await setTierSetting(db, { ...base, namespace: 'billing.x' }, NOW)
    expect(await rowsOf(db)).toHaveLength(1)
  })
  test('unknown tier', async () => {
    const { db } = await two()
    await rejectsWith(setTierSetting(db, { ...base, tier: 'best' }, NOW), 'Unknown tier "best".')
  })
  test('unregistered namespace', async () => {
    const { db } = await two()
    await rejectsWith(setTierSetting(db, { ...base, namespace: 'billing.x' }, NOW), 'Namespace "billing.x" is not registered.')
    expect(await rowsOf(db)).toHaveLength(0)
  })
  test.each([['pinned', { pinnedModel: 'nope/1' }], ['fallback', { fallbackModels: ['nope/1'] }]])('a %s id not in the catalog', async (_n, over) => {
    const { db } = await two()
    await rejectsWith(setTierSetting(db, { ...base, ...over }, NOW), 'No model with id "nope/1".')
  })
  test('free tier: a pinned model must be free', async () => {
    const { db } = await two()
    await rejectsWith(setTierSetting(db, { ...base, tier: 'free', fallbackModels: [] }, NOW), 'Only a free model can be pinned on the free tier.')
  })
  test('free tier: a fallback model must be free', async () => {
    const { db } = await withModels(model('openrouter/x/a', { is_free: 1 }), model('openrouter/x/b'))
    await rejectsWith(setTierSetting(db, { ...base, tier: 'free' }, NOW), 'Only a free model can be a fallback on the free tier.')
  })
  test('more than 2 fallback models', async () => {
    const { db } = await two()
    await rejectsWith(
      setTierSetting(db, { ...base, fallbackModels: ['openrouter/x/b', 'openrouter/x/c', 'openrouter/x/d'] }, NOW),
      'A tier has at most 2 fallback models.',
    )
  })
  test('the pinned id and repeated ids are removed from the fallbacks', async () => {
    const { db } = await withModels(model('openrouter/x/a'), model('openrouter/x/b'))
    await setTierSetting(db, { ...base, pinnedModel: 'openrouter/x/a', fallbackModels: ['openrouter/x/a', 'openrouter/x/b', 'openrouter/x/b'] }, NOW)
    expect((await rowsOf(db))[0]).toMatchObject({ pinned_model: 'openrouter/x/a', fallback_models: '["openrouter/x/b"]' })
  })
  test('no pin and no fallbacks deletes the row', async () => {
    const { db } = await two()
    await setTierSetting(db, base, NOW)
    await setTierSetting(db, { ...base, pinnedModel: null, fallbackModels: [] }, NOW)
    expect(await rowsOf(db)).toHaveLength(0)
  })
})

describe('setThresholds', () => {
  test('saved and read back', async () => {
    const { db } = await withModels()
    const t = { fastCheapMinSpeed: 80, fastSmartMinSpeed: 60, fastSmartMinQuality: 75 }
    await setThresholds(db, t, NOW)
    expect(await readThresholds(db)).toEqual(t)
  })
  test.each([
    [{ fastCheapMinSpeed: 80, fastSmartMinSpeed: 60 }],
    [{ fastCheapMinSpeed: 101, fastSmartMinSpeed: 60, fastSmartMinQuality: 75 }],
    [{ fastCheapMinSpeed: 80, fastSmartMinSpeed: -1, fastSmartMinQuality: 75 }],
    [{ fastCheapMinSpeed: 80, fastSmartMinSpeed: 60, fastSmartMinQuality: Number.NaN }],
  ])('%j is refused', async (bad) => {
    const { db } = await withModels()
    await rejectsWith(setThresholds(db, bad as never, NOW), 'A threshold is a number from 0 to 100.')
    expect(await db.selectFrom('settings').selectAll().execute()).toHaveLength(0)
  })
})

describe('setAutoApprove', () => {
  test('on, on, off leaves only the second provider', async () => {
    const { db } = await withModels()
    await setAutoApprove(db, 'openrouter', true, NOW)
    await setAutoApprove(db, 'openai', true, NOW)
    await setAutoApprove(db, 'openrouter', false, NOW)
    expect(await getSetting(db, 'catalog.auto_approve')).toEqual({ openai: true })
  })
  test('unknown provider', async () => {
    const { db } = await withModels()
    await rejectsWith(setAutoApprove(db, 'nope', true, NOW), 'This gateway cannot list models for "nope".')
  })
})

describe('setScoreFeed', () => {
  test('saved each time', async () => {
    const { db } = await withModels()
    await setScoreFeed(db, 'openrouter-benchmarks', NOW)
    expect(await getSetting(db, 'scores.feed')).toBe('openrouter-benchmarks')
    await setScoreFeed(db, 'off', NOW)
    expect(await getSetting(db, 'scores.feed')).toBe('off')
  })
  test('unknown feed', async () => {
    const { db } = await withModels()
    await rejectsWith(setScoreFeed(db, 'other' as never, NOW), 'Unknown score feed "other".')
  })
  test('turning it off puts estimates back on feed-scored rows only', async () => {
    const { db, get } = await withModels(
      model('openrouter/a', { quality: 71.2, quality_source: 'feed' }),
      model('openrouter/b', { quality: 99, quality_source: 'admin' }),
    )
    await setScoreFeed(db, 'off', NOW)
    expect(await get('openrouter/a')).toMatchObject({ quality: 72, quality_source: 'estimated' })
    expect(await get('openrouter/b')).toMatchObject({ quality: 99, quality_source: 'admin' })
  })
})
