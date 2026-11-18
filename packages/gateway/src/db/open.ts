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

export function openPostgres(url: string): Db {
  // BIGINT (type 20) holds millisecond times, which fit a JS number. Parse to number, not string.
  // onnotice is a no-op: postgres.js prints every NOTICE by default, and `CREATE TABLE IF NOT EXISTS`
  // sends one on each start after the first.
  const pg = postgres(url, {
    types: { int8: { to: 20, from: [20], serialize: String, parse: Number } },
    onnotice: () => {},
  })
  return new Kysely<DB>({ dialect: new PostgresJSDialect({ postgres: pg }) })
}
