import { expect, test } from 'vitest'
import { syncCatalog } from '../src/catalog/sync'
import type { CatalogSource, SourceModel } from '../src/catalog/sources/types'
import { openD1 } from '../src/db/d1'
import { migrateD1 } from '../src/db/migrate-d1'
import { encryptSecret } from '../src/vault'
import { fakeD1 } from './fake-d1'
import { makeDeps } from './helpers'

const m = (id: string): SourceModel => ({ providerModelId: id, inputPrice: 1, outputPrice: 5, cachedInputPrice: null, contextWindow: 1000, modalities: ['text'] })
const source = (models: SourceModel[]): CatalogSource => ({ provider: 'openrouter', list: async () => models })

async function d1Deps() {
  const { deps } = await makeDeps()
  const d1 = fakeD1()
  await migrateD1(d1)
  const withD1 = { ...deps, db: openD1(d1) }
  const enc = await encryptSecret(deps.masterKey, 'sk-or-test-key-1234')
  await withD1.db.insertInto('provider_keys').values({ id: 'k1', provider: 'openrouter', label: 'main', ...enc, status: 'active', drain_until: null, created_at: deps.now() }).execute()
  return { deps: withD1, d1 }
}

test('250 new models go in with every statement under the 100-value limit', async () => {
  const { deps, d1 } = await d1Deps()
  const report = await syncCatalog(deps, { openrouter: source(Array.from({ length: 250 }, (_, i) => m(`model-${i}`))) })
  expect(report.providers.openrouter).toMatchObject({ ok: true, added: 250 })
  expect(Number((await deps.db.selectFrom('catalog_models').select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n)).toBe(250)
  // A model row has 16 columns, so 6 rows fit in one statement.
  expect(d1.queries.filter((q) => q.startsWith('insert into "catalog_models"')).length).toBe(Math.ceil(250 / 6))
})

test('the score pass updates models with equal new scores in groups, not one statement per model', async () => {
  const { deps, d1 } = await d1Deps()
  const list = Array.from({ length: 300 }, (_, i) => m(`model-${i}`))
  await syncCatalog(deps, { openrouter: source(list) })
  // Make every stored score wrong, so the next run has to fix 300 rows.
  d1.raw.prepare("UPDATE catalog_models SET quality = 1, speed = 1 WHERE quality_source = 'estimated'").run()
  d1.queries.length = 0
  await syncCatalog(deps, { openrouter: source(list) })
  const updates = d1.queries.filter((q) => q.startsWith('update "catalog_models"'))
  // 300 ids in groups of 90, for quality and for speed.
  expect(updates.length).toBeLessThanOrEqual(8)
  const rows = await deps.db.selectFrom('catalog_models').select(['quality', 'speed']).execute()
  expect(rows.every((r) => r.quality === 72 && r.speed === 65)).toBe(true)
})

test('retiring many models at once stays under the 100-value limit', async () => {
  const { deps } = await d1Deps()
  await syncCatalog(deps, { openrouter: source(Array.from({ length: 250 }, (_, i) => m(`model-${i}`))) })
  const report = await syncCatalog(deps, { openrouter: source([m('model-0')]) })
  expect(report.providers.openrouter).toMatchObject({ ok: true, retired: 249 })
})
