import { MIGRATIONS } from './migrations'
import type { D1Like } from './d1'

type Migration = { id: string; statements: string[] }

/**
 * Applies the migrations that have not run yet to a D1 database. Returns how many this call applied.
 * D1 has no interactive transactions, so each migration is one `batch()`: its statements and the
 * `_migrations` row succeed or fail together. If two Workers start at once, the second one's batch
 * fails on the first one's tables. It then checks the record, and carries on when the migration is done.
 */
export async function migrateD1(d1: D1Like, migrations: Migration[] = MIGRATIONS): Promise<number> {
  await d1.prepare('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)').run()
  const doneIds = async () => new Set(((await d1.prepare('SELECT id FROM _migrations').all()).results as { id: string }[]).map((r) => r.id))
  let done = await doneIds()
  let count = 0
  for (const m of migrations) {
    if (done.has(m.id)) continue
    try {
      await d1.batch([
        ...m.statements.map((s) => d1.prepare(s)),
        d1.prepare('INSERT INTO _migrations (id, applied_at) VALUES (?, ?)').bind(m.id, Date.now()),
      ])
      count++
    } catch (e) {
      done = await doneIds()
      if (!done.has(m.id)) throw new Error(`Migration ${m.id} failed on D1: ${e instanceof Error ? e.message : 'unknown error'}`)
    }
  }
  return count
}
