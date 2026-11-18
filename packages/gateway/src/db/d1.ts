import { Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler, type CompiledQuery, type DatabaseConnection, type Dialect, type Driver, type QueryResult } from 'kysely'
import type { DB, Db } from './types'

// A Cloudflare D1 database as a Kysely dialect. D1 speaks SQLite, so the SQLite compiler is used.
// This file imports nothing from Node, so it runs on Workers. The types below are the small part of
// the D1 binding that this code uses, so no Cloudflare types package is needed.

export interface D1Result { results?: unknown[]; success?: boolean; meta: { changes?: number; last_row_id?: number | null } }
export interface D1Statement {
  bind(...values: unknown[]): D1Statement
  all(): Promise<D1Result>
  run(): Promise<D1Result>
}
export interface D1Like {
  prepare(sql: string): D1Statement
  /** Runs the statements in order as one transaction. If one fails, none is kept. */
  batch(statements: D1Statement[]): Promise<D1Result[]>
}

/**
 * The most values one D1 statement can bind (Cloudflare D1 limits, "Maximum bound parameters per query").
 * A multi-row insert must keep rows x columns at or under this.
 */
export const D1_MAX_PARAMS = 100

/** Tells D1 apart from SQLite, which has the same compiler. */
class D1Adapter extends SqliteAdapter {}

const NO_TRANSACTIONS = 'D1 has no interactive transactions. Use one statement, or D1 batch() for several that must succeed together.'

class D1Connection implements DatabaseConnection {
  constructor(private readonly d1: D1Like) {}

  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    const r = await this.d1.prepare(q.sql).bind(...q.parameters).all()
    const changes = r.meta?.changes ?? 0
    return {
      rows: (r.results ?? []) as R[],
      // 0 is a real answer here. Callers test `numUpdatedRows === 0` to see that a guarded UPDATE matched nothing.
      numAffectedRows: BigInt(changes),
      insertId: r.meta?.last_row_id == null ? undefined : BigInt(r.meta.last_row_id),
    }
  }

  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> { throw new Error('D1 does not support streaming queries.') }
}

class D1Driver implements Driver {
  constructor(private readonly d1: D1Like) {}
  async init() {}
  async acquireConnection() { return new D1Connection(this.d1) }
  async beginTransaction(): Promise<void> { throw new Error(NO_TRANSACTIONS) }
  async commitTransaction(): Promise<void> { throw new Error(NO_TRANSACTIONS) }
  async rollbackTransaction(): Promise<void> { throw new Error(NO_TRANSACTIONS) }
  async releaseConnection() {}
  async destroy() {}
}

class D1Dialect implements Dialect {
  constructor(private readonly d1: D1Like) {}
  createAdapter = () => new D1Adapter()
  createDriver = () => new D1Driver(this.d1)
  createIntrospector = (db: Kysely<unknown>) => new SqliteIntrospector(db)
  createQueryCompiler = () => new SqliteQueryCompiler()
}

export function openD1(d1: D1Like): Db {
  return new Kysely<DB>({ dialect: new D1Dialect(d1) })
}

export const isD1 = (db: Db) => db.getExecutor().adapter instanceof D1Adapter

/** Rows one multi-row INSERT may hold: the database's bound-value limit divided by the columns in a row. */
export function insertRowsPerStatement(db: Db, columns: number, otherwise: number): number {
  return isD1(db) ? Math.max(1, Math.floor(D1_MAX_PARAMS / columns)) : otherwise
}

/** Ids per `IN (...)` list or per grouped UPDATE. The other values in the same statement stay under D1_MAX_PARAMS. */
export const IN_LIST_CHUNK = 90

export function inChunks<T>(list: T[], size = IN_LIST_CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}
