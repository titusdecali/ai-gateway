import { sql } from 'kysely'
import { MIGRATIONS } from './migrations'
import type { Db, Dialect } from './types'

export function forDialect(stmt: string, dialect: Dialect): string {
  if (dialect === 'sqlite') return stmt
  return stmt.replace(/\bINTEGER\b/g, 'BIGINT').replace(/\bREAL\b/g, 'DOUBLE PRECISION')
}

/**
 * Any number that no other part of this gateway uses as an advisory lock key. All gateways that
 * share one Postgres database take the same lock, so only one of them runs migrations at a time.
 */
export const MIGRATION_LOCK_KEY = 7_419_203_564

/**
 * Applies the migrations that have not run yet. Returns how many this call applied.
 * Each migration runs in its own transaction. On Postgres the transaction first takes an advisory
 * lock (released at commit), then checks again whether the migration is done. A second gateway that
 * starts at the same time waits, finds the migration done, and skips it.
 */
export async function migrate(db: Db, dialect: Dialect): Promise<number> {
  let count = 0
  for (const m of MIGRATIONS) {
    const ran = await db.transaction().execute(async (trx) => {
      if (dialect === 'postgres') await sql`SELECT pg_advisory_xact_lock(${sql.lit(MIGRATION_LOCK_KEY)})`.execute(trx)
      await sql.raw(forDialect('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)', dialect)).execute(trx)
      const done = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${m.id}`.execute(trx)
      if (done.rows.length > 0) return false
      for (const s of m.statements) await sql.raw(forDialect(s, dialect)).execute(trx)
      await sql`INSERT INTO _migrations (id, applied_at) VALUES (${m.id}, ${Date.now()})`.execute(trx)
      return true
    })
    if (ran) count++
  }
  return count
}
