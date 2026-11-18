import { expect, test } from 'vitest'
import { openSqlite } from '../src/db/open'
import { forDialect, migrate } from '../src/db/migrate'
import { makeTestDb, model, TEST_PG_URL } from './helpers'

test('migrate creates every table and is safe to run twice', async () => {
  const db = openSqlite(':memory:')
  expect(await migrate(db, 'sqlite')).toBeGreaterThan(0)
  expect(await migrate(db, 'sqlite')).toBe(0)
  await db.insertInto('namespaces').values({ name: 'billing.x', created_at: 1, log_text: 0, text_retention_days: null }).execute()
  const rows = await db.selectFrom('namespaces').selectAll().execute()
  expect(rows).toEqual([{ name: 'billing.x', created_at: 1, log_text: 0, text_retention_days: null }])
  for (const t of ['users', 'provider_keys', 'gateway_tokens', 'catalog_models', 'request_ids', 'call_logs'] as const) {
    expect(await db.selectFrom(t).selectAll().execute()).toEqual([])
  }
})

test.skipIf(!TEST_PG_URL)('postgres: migrate is safe to run twice and integer columns come back as numbers', async () => {
  const db = await makeTestDb()
  expect(await migrate(db, 'postgres')).toBe(0)
  const createdAt = 1_700_000_000_000 // larger than a 32-bit integer, so it needs BIGINT
  await db.insertInto('namespaces').values({ name: 'billing.x', created_at: createdAt, log_text: 0, text_retention_days: null }).execute()
  await db.insertInto('catalog_models').values(model('openrouter/x/free', { is_free: 1, input_price: 0.25 })).execute()
  expect(await db.selectFrom('namespaces').selectAll().execute())
    .toEqual([{ name: 'billing.x', created_at: createdAt, log_text: 0, text_retention_days: null }])
  const free = await db.selectFrom('catalog_models').select(['id', 'is_free', 'input_price']).where('is_free', '=', 1).execute()
  expect(free).toEqual([{ id: 'openrouter/x/free', is_free: 1, input_price: 0.25 }])
})

test('forDialect maps column types for postgres only', () => {
  const s = 'CREATE TABLE t (a INTEGER NOT NULL, b REAL, c TEXT)'
  expect(forDialect(s, 'sqlite')).toBe(s)
  expect(forDialect(s, 'postgres')).toBe('CREATE TABLE t (a BIGINT NOT NULL, b DOUBLE PRECISION, c TEXT)')
})

test('migration 0002 adds the routing tables and columns', async () => {
  const db = await makeTestDb()
  await db.insertInto('tier_settings').values({ namespace: '*', tier: 'cheapest', pinned_model: null, fallback_models: null, updated_at: 1 }).execute()
  await db.insertInto('catalog_models').values(model('openrouter/a/b')).execute()
  const m = await db.selectFrom('catalog_models').select(['quality_source', 'speed_source', 'price_source']).executeTakeFirstOrThrow()
  expect(m).toEqual({ quality_source: 'estimated', speed_source: 'estimated', price_source: 'provider' })
})
