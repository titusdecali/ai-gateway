import { expect, test } from 'vitest'
import { openSqlite } from '../src/db/open'
import { forDialect, migrate } from '../src/db/migrate'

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

test('forDialect maps column types for postgres only', () => {
  const s = 'CREATE TABLE t (a INTEGER NOT NULL, b REAL, c TEXT)'
  expect(forDialect(s, 'sqlite')).toBe(s)
  expect(forDialect(s, 'postgres')).toBe('CREATE TABLE t (a BIGINT NOT NULL, b DOUBLE PRECISION, c TEXT)')
})
