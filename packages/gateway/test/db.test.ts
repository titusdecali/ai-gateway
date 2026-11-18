import { expect, test } from 'vitest'
import { openSqlite } from '../src/db/open'
import { forDialect, migrate, MIGRATION_LOCK_KEY } from '../src/db/migrate'
import { sql } from 'kysely'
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

test.skipIf(!TEST_PG_URL)('postgres: two gateways that start together run each migration once', async () => {
  const db = await makeTestDb({ migrate: false })
  // Five starts at the same moment. Without the lock, they race on the same CREATE TABLE and fail.
  const counts = await Promise.all([1, 2, 3, 4, 5].map(() => migrate(db, 'postgres')))
  const total = (await sql<{ n: number }>`SELECT COUNT(*) AS n FROM _migrations`.execute(db)).rows[0]!.n
  expect(counts.reduce((a, b) => a + b, 0)).toBe(Number(total))
  expect(Number(total)).toBeGreaterThan(0)
  expect(await migrate(db, 'postgres')).toBe(0)
})

test.skipIf(!TEST_PG_URL)('postgres: a migration waits while another connection holds the migration lock', async () => {
  const db = await makeTestDb({ migrate: false })
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  let locked!: () => void
  const gotLock = new Promise<void>((r) => { locked = r })
  const holder = db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_KEY})`.execute(trx)
    locked()
    await held
  })
  await gotLock
  let done = false
  const run = migrate(db, 'postgres').then((n) => { done = true; return n })
  await new Promise((r) => setTimeout(r, 300))
  expect(done).toBe(false)
  release()
  await holder
  expect(await run).toBeGreaterThan(0)
})
