import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { PostgresJSDialect } from 'kysely-postgres-js'
import postgres from 'postgres'
import type { DB, Db } from './types'

export function openSqlite(path: string): Db {
  const database = new Database(path)
  database.pragma('journal_mode = WAL')
  return new Kysely<DB>({ dialect: new SqliteDialect({ database }) })
}

/**
 * The connection URL and options for postgres.js. A `pgbouncer=true` value in the query means the
 * database sits behind a transaction-mode pooler (PgBouncer, Supabase, Neon). Such a pooler cannot
 * keep prepared statements, so they are turned off. The value is removed from the URL, because
 * the server would refuse a setting it does not know.
 */
export function openPostgresOptions(url: string, extra: { max?: number } = {}): { url: string; options: postgres.Options<{}> } {
  const at = url.indexOf('?')
  let cleaned = url
  let pooled = false
  if (at !== -1) {
    const kept = url.slice(at + 1).split('&').filter((pair) => {
      const isPooler = /^pgbouncer=true$/i.test(pair)
      if (isPooler) pooled = true
      return !isPooler && pair !== ''
    })
    cleaned = kept.length > 0 ? `${url.slice(0, at)}?${kept.join('&')}` : url.slice(0, at)
  }
  return {
    url: cleaned,
    options: {
      ...(pooled ? { prepare: false } : {}),
      ...(extra.max !== undefined ? { max: extra.max } : {}),
      // BIGINT (type 20) holds millisecond times, which fit a JS number. Parse to number, not string.
      // onnotice is a no-op: postgres.js prints every NOTICE by default, and `CREATE TABLE IF NOT EXISTS`
      // sends one on each start after the first.
      types: { int8: { to: 20, from: [20], serialize: String, parse: Number } },
      onnotice: () => {},
    },
  }
}

/** `max` caps open connections. A host that runs many short-lived copies (Vercel) sets it low. */
export function openPostgres(url: string, extra: { max?: number } = {}): Db {
  const opened = openPostgresOptions(url, extra)
  return new Kysely<DB>({ dialect: new PostgresJSDialect({ postgres: postgres(opened.url, opened.options) }) })
}
