import { expect, test } from 'vitest'
import { isD1, openD1 } from '../src/db/d1'
import { migrateD1 } from '../src/db/migrate-d1'
import { MIGRATIONS } from '../src/db/migrations'
import { migrate } from '../src/db/migrate'
import { openSqlite } from '../src/db/open'
import { sql } from 'kysely'
import { fakeD1 } from './fake-d1'

test('the fake keeps the D1 limits: 100 values, no BEGIN', async () => {
  const d1 = fakeD1()
  await expect(d1.prepare(`SELECT ${'?,'.repeat(100)}?`).bind(...new Array(101).fill(1)).all()).rejects.toThrow(/too many SQL variables/)
  await expect(d1.prepare('BEGIN').run()).rejects.toThrow(/batch/)
})

test('reads and writes through Kysely, and counts changed rows including zero', async () => {
  const db = openD1(fakeD1())
  await sql`CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER)`.execute(db)
  await sql`INSERT INTO t VALUES ('a', 1), ('b', 2)`.execute(db)
  const up = await sql`UPDATE t SET n = 9 WHERE id = ${'a'}`.execute(db)
  expect(Number(up.numAffectedRows)).toBe(1)
  // Zero rows must read as 0, not undefined. Code such as `Number(res.numUpdatedRows) === 0` depends on it.
  const none = await sql`UPDATE t SET n = 9 WHERE id = ${'zzz'}`.execute(db)
  expect(none.numAffectedRows).toBe(0n)
  const rows = await sql<{ id: string; n: number }>`SELECT id, n FROM t ORDER BY id`.execute(db)
  expect(rows.rows).toEqual([{ id: 'a', n: 9 }, { id: 'b', n: 2 }])
})

test('db.transaction() says what to do instead', async () => {
  const db = openD1(fakeD1())
  await expect(db.transaction().execute(async () => 1)).rejects.toThrow(/interactive transactions/)
})

test('isD1 tells D1 from SQLite', () => {
  expect(isD1(openD1(fakeD1()))).toBe(true)
  expect(isD1(openSqlite(':memory:'))).toBe(false)
})

test('migrateD1 applies every migration once, and builds the same tables as SQLite', async () => {
  const d1 = fakeD1()
  expect(await migrateD1(d1)).toBe(MIGRATIONS.length)
  expect(await migrateD1(d1)).toBe(0)
  const lite = openSqlite(':memory:')
  await migrate(lite, 'sqlite')
  const names = (r: { rows: { name: string }[] }) => r.rows.map((x) => x.name).filter((n) => !n.startsWith('sqlite_')).sort()
  const q = sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type IN ('table','index') ORDER BY name`
  expect(names(await q.execute(openD1(d1)))).toEqual(names(await q.execute(lite)))
})

test('a migration that fails half way leaves nothing behind', async () => {
  const d1 = fakeD1()
  const bad = [
    { id: '0001_ok', statements: ['CREATE TABLE a (id TEXT)'] },
    { id: '0002_bad', statements: ['CREATE TABLE b (id TEXT)', 'CREATE TABLE a (id TEXT)'] },
  ]
  await expect(migrateD1(d1, bad)).rejects.toThrow(/0002_bad/)
  const tables = d1.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name)
  expect(tables).toContain('a')
  expect(tables).not.toContain('b')
  expect(d1.raw.prepare('SELECT id FROM _migrations').all()).toEqual([{ id: '0001_ok' }])
})

test('two starts at the same time both finish, and each migration is recorded once', async () => {
  const d1 = fakeD1()
  const [a, b] = await Promise.all([migrateD1(d1), migrateD1(d1)])
  expect(a + b).toBeGreaterThanOrEqual(MIGRATIONS.length)
  const ids = d1.raw.prepare('SELECT id FROM _migrations').all().map((r: any) => r.id)
  expect(ids.sort()).toEqual(MIGRATIONS.map((m) => m.id).sort())
})
