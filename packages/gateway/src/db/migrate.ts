import { sql } from 'kysely'
import { MIGRATIONS } from './migrations'
import type { Db, Dialect } from './types'

export function forDialect(stmt: string, dialect: Dialect): string {
  if (dialect === 'sqlite') return stmt
  return stmt.replace(/\bINTEGER\b/g, 'BIGINT').replace(/\bREAL\b/g, 'DOUBLE PRECISION')
}

export async function migrate(db: Db, dialect: Dialect): Promise<number> {
  await sql.raw(forDialect('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)', dialect)).execute(db)
  const done = await sql<{ id: string }>`SELECT id FROM _migrations`.execute(db)
  const applied = new Set(done.rows.map((r) => r.id))
  let count = 0
  for (const m of MIGRATIONS) {
    if (applied.has(m.id)) continue
    await db.transaction().execute(async (trx) => {
      for (const s of m.statements) await sql.raw(forDialect(s, dialect)).execute(trx)
      await sql`INSERT INTO _migrations (id, applied_at) VALUES (${m.id}, ${Date.now()})`.execute(trx)
    })
    count++
  }
  return count
}
