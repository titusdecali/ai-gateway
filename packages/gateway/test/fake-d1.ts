import Database from 'better-sqlite3'
import type { D1Like, D1Result, D1Statement } from '../src/db/d1'

/** The most values one D1 statement can bind. A statement with more fails on the real service. */
export const D1_MAX_PARAMS = 100

/**
 * A stand-in for a D1 binding, backed by SQLite in memory. It keeps the limits of the real service
 * that matter to this code: at most 100 bound values per statement, no BEGIN or COMMIT, and a batch
 * that succeeds or fails as a whole. It cannot copy D1's speed or its per-request query limit.
 */
export function fakeD1(database: Database.Database = new Database(':memory:')): D1Like & { raw: Database.Database; queries: string[] } {
  const queries: string[] = []
  function exec(sql: string, params: unknown[]): D1Result {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql)) throw new Error('D1_ERROR: transaction statements are not allowed. Use batch().')
    if (params.length > D1_MAX_PARAMS) throw new Error(`D1_ERROR: too many SQL variables (${params.length}, the limit is ${D1_MAX_PARAMS})`)
    queries.push(sql)
    const stmt = database.prepare(sql)
    if (stmt.reader) {
      const results = stmt.all(...params) as unknown[]
      return { results, success: true, meta: { changes: results.length, last_row_id: null } }
    }
    const r = stmt.run(...params)
    return { results: [], success: true, meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } }
  }
  const make = (sql: string, params: unknown[]): D1Statement => ({
    bind: (...values) => make(sql, values),
    all: async () => exec(sql, params),
    run: async () => exec(sql, params),
    // Read by batch() only.
    sql, params,
  } as D1Statement & { sql: string; params: unknown[] })
  return {
    raw: database,
    queries,
    prepare: (sql) => make(sql, []),
    async batch(statements) {
      const run = database.transaction(() => statements.map((s) => { const x = s as unknown as { sql: string; params: unknown[] }; return exec(x.sql, x.params) }))
      return run()
    },
  }
}
