import type { KyselyPlugin } from 'kysely'
import { describe, expect, test } from 'vitest'
import { setModelPrice, setModelScores } from '../src/catalog/admin'
import { syncCatalog, type SyncDeps } from '../src/catalog/sync'
import { SourceError, type CatalogSource, type SourceModel } from '../src/catalog/sources/types'
import type { Db } from '../src/db/types'
import { encryptSecret } from '../src/vault'
import { getSetting, setSetting } from '../src/settings'
import { fixture, makeDeps, model } from './helpers'

const KEY = 'sk-or-test-key-1234'
const MODELS_URL = 'https://openrouter.ai/api/v1/models'
const BENCH_URL = 'https://openrouter.ai/api/v1/benchmarks?source=artificial-analysis'

const m = (id: string, over: Partial<SourceModel> = {}): SourceModel => ({
  providerModelId: id, inputPrice: 1, outputPrice: 5, cachedInputPrice: null, contextWindow: 1000, modalities: ['text'], ...over,
})
const src = (provider: string, models: SourceModel[]): CatalogSource => ({ provider, list: async () => models })
const failing = (provider: string, e: unknown): CatalogSource => ({ provider, list: async () => { throw e } })

async function addKey(deps: SyncDeps, provider: string, status: 'active' | 'retired' = 'active', apiKey = KEY) {
  const enc = await encryptSecret(deps.masterKey, apiKey)
  await deps.db.insertInto('provider_keys').values({
    id: `k-${provider}-${status}`, provider, label: 'main', ...enc, status, drain_until: null, created_at: deps.now(),
  }).execute()
}
const rows = (db: Db) => db.selectFrom('catalog_models').selectAll().orderBy('id').execute()
const row = async (db: Db, id: string) => (await rows(db)).find((r) => r.id === id)

/** A fake fetch that answers by URL and counts calls per URL. */
function router(answers: Record<string, () => Response>) {
  const calls: Record<string, number> = {}
  const fetchFn = (async (url: string) => {
    calls[url] = (calls[url] ?? 0) + 1
    const answer = answers[url]
    if (!answer) throw new Error(`unexpected fetch ${url}`)
    return answer()
  }) as unknown as typeof fetch
  return { fetchFn, calls }
}
const publicList = (ids: Record<string, [string, string]>) => () => new Response(JSON.stringify({
  data: Object.entries(ids).map(([id, [prompt, completion]]) => ({ id, pricing: { prompt, completion } })),
}), { status: 200 })

describe('syncCatalog: new and changed models', () => {
  test('new models enter as pending', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    const report = await syncCatalog(deps, { openrouter: src('openrouter', [m('a'), m('b')]) })
    const all = await rows(deps.db)
    expect(all.map((r) => r.id)).toEqual(['openrouter/a', 'openrouter/b'])
    for (const r of all) {
      expect(r).toMatchObject({
        status: 'pending', first_seen: deps.now(), price_source: 'provider', quality: 72, speed: 65,
        quality_source: 'estimated', speed_source: 'estimated', modalities: '["text"]', is_free: 0,
      })
    }
    expect(report.providers.openrouter).toEqual({ ok: true, added: 2, updated: 0, retired: 0 })
  })

  test('a free model', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await syncCatalog(deps, { openrouter: src('openrouter', [m('f', { inputPrice: 0, outputPrice: 0 })]) })
    expect(await row(deps.db, 'openrouter/f')).toMatchObject({ is_free: 1, quality: 40, speed: 60 })
  })

  test('auto-approve', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await setSetting(deps.db, 'catalog.auto_approve', { openrouter: true }, deps.now())
    await syncCatalog(deps, { openrouter: src('openrouter', [m('a'), m('b')]) })
    expect((await rows(deps.db)).map((r) => r.status)).toEqual(['active', 'active'])
  })

  test('a price change updates the row and keeps its status', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await deps.db.insertInto('catalog_models').values(model('openrouter/a', { first_seen: 5, quality: 72, speed: 65 })).execute()
    const report = await syncCatalog(deps, { openrouter: src('openrouter', [m('a', { inputPrice: 3, outputPrice: 15 })]) })
    expect(await row(deps.db, 'openrouter/a')).toMatchObject({
      input_price: 3, output_price: 15, status: 'active', first_seen: 5, quality: 82, speed: 50,
    })
    expect(report.providers.openrouter).toMatchObject({ ok: true, added: 0, updated: 1, retired: 0 })
  })

  test('no change means no update', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    const sources = { openrouter: src('openrouter', [m('a')]) }
    await syncCatalog(deps, sources)
    const second = await syncCatalog(deps, sources)
    expect(second.providers.openrouter).toEqual({ ok: true, added: 0, updated: 0, retired: 0 })
  })

  test('an admin price is kept', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await deps.db.insertInto('catalog_models').values(model('openrouter/a', { input_price: 9, output_price: 9, price_source: 'admin' })).execute()
    await syncCatalog(deps, { openrouter: src('openrouter', [m('a')]) })
    expect(await row(deps.db, 'openrouter/a')).toMatchObject({ input_price: 9, output_price: 9, price_source: 'admin' })
  })

  test('admin scores are kept', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await deps.db.insertInto('catalog_models').values(model('openrouter/a', { quality: 99, quality_source: 'admin', speed: 65, speed_source: 'estimated' })).execute()
    await syncCatalog(deps, { openrouter: src('openrouter', [m('a', { inputPrice: 3, outputPrice: 15 })]) })
    expect(await row(deps.db, 'openrouter/a')).toMatchObject({ quality: 99, quality_source: 'admin', speed: 50, speed_source: 'estimated' })
  })
})

describe('syncCatalog: which providers are asked', () => {
  test('a provider with no key is skipped', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    let asked = false
    const openai: CatalogSource = { provider: 'openai', list: async () => { asked = true; return [m('x')] } }
    const report = await syncCatalog(deps, { openrouter: src('openrouter', [m('a')]), openai })
    expect((await rows(deps.db)).map((r) => r.id)).toEqual(['openrouter/a'])
    expect(report.providers).not.toHaveProperty('openai')
    expect(asked).toBe(false)
  })

  test('a provider with only a retired key is skipped', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await addKey(deps, 'openai', 'retired')
    let asked = false
    const openai: CatalogSource = { provider: 'openai', list: async () => { asked = true; return [m('x')] } }
    const report = await syncCatalog(deps, { openrouter: src('openrouter', [m('a')]), openai })
    expect((await rows(deps.db)).map((r) => r.id)).toEqual(['openrouter/a'])
    expect(report.providers).not.toHaveProperty('openai')
    expect(asked).toBe(false)
  })

  test('the key is decrypted and passed', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    let seen = ''
    await syncCatalog(deps, { openrouter: { provider: 'openrouter', list: async (apiKey) => { seen = apiKey; return [m('a')] } } })
    expect(seen).toBe(KEY)
  })
})

describe('syncCatalog: retiring', () => {
  test('a model the provider dropped is retired', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await deps.db.insertInto('catalog_models').values([model('openrouter/a'), model('openrouter/b')]).execute()
    const report = await syncCatalog(deps, { openrouter: src('openrouter', [m('a')]) })
    expect((await row(deps.db, 'openrouter/b'))?.status).toBe('retired')
    expect((await row(deps.db, 'openrouter/a'))?.status).toBe('active')
    expect(report.providers.openrouter).toMatchObject({ retired: 1 })
  })

  test.each([[false, 'pending'], [true, 'active']])('a retired model that comes back (auto-approve %s) is %s', async (auto, expected) => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    if (auto) await setSetting(deps.db, 'catalog.auto_approve', { openrouter: true }, deps.now())
    await deps.db.insertInto('catalog_models').values(model('openrouter/b', { status: 'retired' })).execute()
    await syncCatalog(deps, { openrouter: src('openrouter', [m('b')]) })
    expect((await row(deps.db, 'openrouter/b'))?.status).toBe(expected)
  })

  test('a failed list retires nothing', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await deps.db.insertInto('catalog_models').values([model('openrouter/a'), model('openrouter/b')]).execute()
    const report = await syncCatalog(deps, { openrouter: failing('openrouter', new SourceError('HTTP 500')) })
    expect((await rows(deps.db)).map((r) => r.status)).toEqual(['active', 'active'])
    expect(report.providers.openrouter).toEqual({ ok: false, added: 0, updated: 0, retired: 0, error: 'HTTP 500' })
  })

  test('an empty list retires nothing', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await deps.db.insertInto('catalog_models').values([model('openrouter/a'), model('openrouter/b')]).execute()
    const report = await syncCatalog(deps, { openrouter: src('openrouter', []) })
    expect((await rows(deps.db)).map((r) => r.status)).toEqual(['active', 'active'])
    expect(report.providers.openrouter).toMatchObject({ ok: false, error: 'the provider returned no models' })
  })
})

describe('syncCatalog: errors', () => {
  test('a source that throws a plain Error', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    const report = await syncCatalog(deps, { openrouter: failing('openrouter', new Error(`boom ${KEY}`)) })
    expect(report.providers.openrouter?.error).toBe('unexpected error')
    const saved = JSON.stringify(await getSetting(deps.db, 'catalog.last_sync'))
    expect(saved).not.toContain(KEY)
    expect(JSON.stringify(report)).not.toContain(KEY)
  })

  test('one provider failing does not stop the others', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await addKey(deps, 'zenmux')
    await syncCatalog(deps, { openrouter: failing('openrouter', new SourceError('HTTP 500')), zenmux: src('zenmux', [m('z')]) })
    expect(await row(deps.db, 'zenmux/z')).toBeDefined()
  })

  test('an odd source value is refused', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await syncCatalog(deps, {
      openrouter: src('openrouter', [m('ok'), m('neg', { inputPrice: -1 }), m('inf', { inputPrice: Infinity }), m('', {})]),
    })
    expect((await rows(deps.db)).map((r) => r.id)).toEqual(['openrouter/ok'])
  })

  test('the same id twice in one list', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    const report = await syncCatalog(deps, { openrouter: src('openrouter', [m('a'), m('a')]) })
    expect(await rows(deps.db)).toHaveLength(1)
    expect(report.providers.openrouter).toMatchObject({ ok: true, added: 1 })
  })

  test('250 new models in one run', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    const many = Array.from({ length: 250 }, (_, i) => m(`model-${i}`))
    const report = await syncCatalog(deps, { openrouter: src('openrouter', many) })
    expect(await rows(deps.db)).toHaveLength(250)
    expect(report.providers.openrouter).toMatchObject({ added: 250 })
  })

  test('the report is saved', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    const report = await syncCatalog(deps, { openrouter: src('openrouter', [m('a')]) })
    expect(await getSetting(deps.db, 'catalog.last_sync')).toEqual(report)
  })
})

describe('syncCatalog: models with no price', () => {
  const noPrice = (id: string) => m(id, { inputPrice: null, outputPrice: null })

  test('a model with no price is not routable', async () => {
    const { fetchFn } = router({ [MODELS_URL]: publicList({ 'other/model': ['0.000001', '0.000002'] }) })
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openai')
    await setSetting(deps.db, 'catalog.auto_approve', { openai: true }, deps.now())
    await syncCatalog(deps, { openai: src('openai', [noPrice('gpt-x')]) })
    expect(await row(deps.db, 'openai/gpt-x')).toMatchObject({ price_source: 'none', input_price: 0, output_price: 0, is_free: 0, status: 'pending' })
  })

  test('a price is filled from the public OpenRouter list', async () => {
    const { fetchFn } = router({ [MODELS_URL]: publicList({ 'openai/gpt-5': ['0.000002', '0.000008'] }) })
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openai')
    await syncCatalog(deps, { openai: src('openai', [noPrice('gpt-5')]) })
    expect(await row(deps.db, 'openai/gpt-5')).toMatchObject({ input_price: 2, output_price: 8, price_source: 'openrouter' })
  })

  test('the public list is fetched once, and only when needed', async () => {
    const { fetchFn, calls } = router({ [MODELS_URL]: publicList({ 'openai/gpt-5': ['0.000002', '0.000008'] }) })
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openai')
    await addKey(deps, 'anthropic')
    await syncCatalog(deps, { openai: src('openai', [noPrice('gpt-5')]), anthropic: src('anthropic', [noPrice('claude-x')]) })
    expect(calls[MODELS_URL]).toBe(1)
    await addKey(deps, 'openrouter')
    await syncCatalog(deps, { openrouter: src('openrouter', [m('a')]) })
    expect(calls[MODELS_URL]).toBe(1)
  })

  test('the public list failing is not fatal', async () => {
    const { fetchFn } = router({ [MODELS_URL]: () => new Response('nope', { status: 500 }) })
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openai')
    const report = await syncCatalog(deps, { openai: src('openai', [noPrice('gpt-5')]) })
    expect(await row(deps.db, 'openai/gpt-5')).toMatchObject({ price_source: 'none' })
    expect(report.providers.openai?.ok).toBe(true)
  })

  test('a price found later upgrades the row', async () => {
    const { fetchFn } = router({ [MODELS_URL]: publicList({ 'openai/gpt-5': ['0.000002', '0.000008'] }) })
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openai')
    await deps.db.insertInto('catalog_models').values(model('openai/gpt-5', {
      provider: 'openai', provider_model_id: 'gpt-5', input_price: 0, output_price: 0, price_source: 'none', status: 'pending',
    })).execute()
    await syncCatalog(deps, { openai: src('openai', [noPrice('gpt-5')]) })
    expect(await row(deps.db, 'openai/gpt-5')).toMatchObject({ input_price: 2, output_price: 8, price_source: 'openrouter', status: 'pending' })
  })
})

describe('syncCatalog: score feed', () => {
  const feedRows = () => [
    model('openrouter/openai/gpt-5', { provider_model_id: 'openai/gpt-5' }),
    model('openai/gpt-5', { provider: 'openai', provider_model_id: 'gpt-5' }),
  ]
  const benchmarks = () => router({ [BENCH_URL]: () => new Response(fixture('benchmarks-openrouter.json'), { status: 200 }) })

  test('the feed is off by default', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    const report = await syncCatalog(deps, { openrouter: src('openrouter', [m('a')]) })
    expect(report.scoreFeed).toBeNull()
  })

  test('the feed sets quality only', async () => {
    const { fetchFn } = benchmarks()
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openrouter')
    await setSetting(deps.db, 'scores.feed', 'openrouter-benchmarks', deps.now())
    await deps.db.insertInto('catalog_models').values(feedRows()).execute()
    const report = await syncCatalog(deps, {})
    for (const id of ['openrouter/openai/gpt-5', 'openai/gpt-5']) {
      expect(await row(deps.db, id)).toMatchObject({ quality: 71.2, quality_source: 'feed', speed_source: 'estimated' })
    }
    expect(report.scoreFeed).toEqual({ ok: true, matched: 2 })
  })

  test('the feed does not overwrite an admin score', async () => {
    const { fetchFn } = benchmarks()
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openrouter')
    await setSetting(deps.db, 'scores.feed', 'openrouter-benchmarks', deps.now())
    const [a, b] = feedRows()
    await deps.db.insertInto('catalog_models').values([{ ...a!, quality: 55, quality_source: 'admin' }, b!]).execute()
    await syncCatalog(deps, {})
    expect(await row(deps.db, 'openrouter/openai/gpt-5')).toMatchObject({ quality: 55, quality_source: 'admin' })
    expect(await row(deps.db, 'openai/gpt-5')).toMatchObject({ quality: 71.2, quality_source: 'feed' })
  })

  test('a model the feed dropped goes back to an estimate', async () => {
    const { fetchFn } = benchmarks()
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openrouter')
    await setSetting(deps.db, 'scores.feed', 'openrouter-benchmarks', deps.now())
    await deps.db.insertInto('catalog_models').values(model('openrouter/other/x', { provider_model_id: 'other/x', quality: 66.6, quality_source: 'feed' })).execute()
    await syncCatalog(deps, {})
    expect(await row(deps.db, 'openrouter/other/x')).toMatchObject({ quality: 72, quality_source: 'estimated' })
  })

  test('the feed is on but there is no OpenRouter key', async () => {
    const { deps } = await makeDeps()
    await setSetting(deps.db, 'scores.feed', 'openrouter-benchmarks', deps.now())
    const report = await syncCatalog(deps, {})
    expect(report.scoreFeed).toEqual({ ok: false, matched: 0, error: 'the feed needs an OpenRouter key' })
  })

  test('the feed fails', async () => {
    const { fetchFn } = router({ [BENCH_URL]: () => new Response('no', { status: 403 }) })
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openrouter')
    await setSetting(deps.db, 'scores.feed', 'openrouter-benchmarks', deps.now())
    await deps.db.insertInto('catalog_models').values(model('openrouter/openai/gpt-5', { provider_model_id: 'openai/gpt-5', quality: 71.2, quality_source: 'feed' })).execute()
    const report = await syncCatalog(deps, {})
    expect(report.scoreFeed).toEqual({ ok: false, matched: 0, error: 'HTTP 403' })
    expect(await row(deps.db, 'openrouter/openai/gpt-5')).toMatchObject({ quality: 71.2, quality_source: 'feed' })
  })
})

/**
 * Returns deps whose database runs `action` once, right after the nth SELECT on catalog_models returns.
 * This puts an admin write between a read and the write that follows it in the sync.
 */
function hookAfterCatalogSelect(deps: SyncDeps, nth: number, action: () => Promise<void>): SyncDeps {
  const catalogSelects = new Set<string>()
  let seen = 0
  const plugin: KyselyPlugin = {
    transformQuery: ({ node, queryId }) => {
      if (node.kind === 'SelectQueryNode' && JSON.stringify(node).includes('catalog_models')) catalogSelects.add(queryId.queryId)
      return node
    },
    transformResult: async ({ result, queryId }) => {
      if (catalogSelects.has(queryId.queryId) && ++seen === nth) await action()
      return result
    },
  }
  return { ...deps, db: deps.db.withPlugin(plugin) }
}

describe('syncCatalog: races and guards', () => {
  test('an admin price saved during a sync is kept', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await deps.db.insertInto('catalog_models').values(model('openrouter/a')).execute()
    const hooked = hookAfterCatalogSelect(deps, 1, () => setModelPrice(deps.db, 'openrouter/a', { inputPrice: 9, outputPrice: 9 }))
    await syncCatalog(hooked, { openrouter: src('openrouter', [m('a', { inputPrice: 3, outputPrice: 15 })]) })
    expect(await row(deps.db, 'openrouter/a')).toMatchObject({ input_price: 9, output_price: 9, price_source: 'admin' })
  })

  test('admin scores saved during a sync are kept', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    await deps.db.insertInto('catalog_models').values(model('openrouter/a')).execute()
    const hooked = hookAfterCatalogSelect(deps, 2, () => setModelScores(deps.db, 'openrouter/a', { quality: 99, speed: 11 }))
    await syncCatalog(hooked, { openrouter: src('openrouter', [m('a')]) })
    expect(await row(deps.db, 'openrouter/a')).toMatchObject({ quality: 99, quality_source: 'admin', speed: 11, speed_source: 'admin' })
  })

  test('a row inserted by someone else during the insert does not stop the sync', async () => {
    const { deps } = await makeDeps()
    await addKey(deps, 'openrouter')
    const hooked = hookAfterCatalogSelect(deps, 1, async () => { await deps.db.insertInto('catalog_models').values(model('openrouter/a')).execute() })
    const report = await syncCatalog(hooked, { openrouter: src('openrouter', [m('a')]) })
    expect(await rows(deps.db)).toHaveLength(1)
    expect(await getSetting(deps.db, 'catalog.last_sync')).toEqual(report)
  })

  test.each([[true, 'active'], [false, 'pending']])('a pending model that gets its first price (auto-approve %s) becomes %s', async (auto, expected) => {
    const { fetchFn } = router({ [MODELS_URL]: publicList({ 'openai/gpt-5': ['0.000002', '0.000008'] }) })
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openai')
    if (auto) await setSetting(deps.db, 'catalog.auto_approve', { openai: true }, deps.now())
    await deps.db.insertInto('catalog_models').values(model('openai/gpt-5', {
      provider: 'openai', provider_model_id: 'gpt-5', input_price: 0, output_price: 0, price_source: 'none', status: 'pending',
    })).execute()
    await syncCatalog(deps, { openai: src('openai', [m('gpt-5', { inputPrice: null, outputPrice: null })]) })
    expect(await row(deps.db, 'openai/gpt-5')).toMatchObject({ price_source: 'openrouter', status: expected })
  })

  test('a feed that returns no scores is a failure and keeps old feed scores', async () => {
    const { fetchFn } = router({ [BENCH_URL]: () => new Response(JSON.stringify({ data: [] }), { status: 200 }) })
    const { deps } = await makeDeps(fetchFn)
    await addKey(deps, 'openrouter')
    await setSetting(deps.db, 'scores.feed', 'openrouter-benchmarks', deps.now())
    await deps.db.insertInto('catalog_models').values(model('openrouter/openai/gpt-5', { provider_model_id: 'openai/gpt-5', quality: 71.2, quality_source: 'feed' })).execute()
    const report = await syncCatalog(deps, {})
    expect(report.scoreFeed).toEqual({ ok: false, matched: 0, error: 'the feed returned no scores' })
    expect(await row(deps.db, 'openrouter/openai/gpt-5')).toMatchObject({ quality: 71.2, quality_source: 'feed' })
  })
})
