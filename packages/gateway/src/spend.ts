import { sql, type Expression, type ExpressionBuilder, type SqlBool } from 'kysely'
import { IN_LIST_CHUNK } from './db/d1'
import type { DB, Db } from './db/types'

// Every spend and call-count query lives here. Alerts, caps, and reports read call_logs only through this file.
// Queries use the Kysely builder and a plain COALESCE, so they are the same on SQLite and Postgres.

export type ScopeType = 'all' | 'namespace' | 'actor' | 'owner' | 'provider' | 'model'
export type Metric = 'spend' | 'calls'
export type TimeWindow = 'hour' | 'day' | 'month'
/** value is null only for type 'all'. */
export interface Scope { type: ScopeType; value: string | null; /** Namespace only: match the exact name, not its children. */ exact?: true }

type LogColumn = 'namespace' | 'actor_id' | 'owner_id' | 'provider' | 'model'

const SCOPE_COLUMN: Record<Exclude<ScopeType, 'all'>, LogColumn> = {
  namespace: 'namespace', actor: 'actor_id', owner: 'owner_id', provider: 'provider', model: 'model',
}

// A rejected call never reached a provider, so it is not a call. The other three statuses are.
// Reports import this list, so dashboard calls match alert calls.
export const COUNTED_STATUSES = ['ok', 'failed', 'aborted']

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/** UTC start of the hour, day, or month that holds `now`. */
export function windowStart(now: number, w: TimeWindow): number {
  if (w === 'hour') return Math.floor(now / HOUR_MS) * HOUR_MS
  if (w === 'day') return Math.floor(now / DAY_MS) * DAY_MS
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
}

/** UTC start of the window after the one that holds `now`. */
export function nextWindowStart(now: number, w: TimeWindow): number {
  if (w === 'hour') return windowStart(now, 'hour') + HOUR_MS
  if (w === 'day') return windowStart(now, 'day') + DAY_MS
  const d = new Date(now)
  // Date.UTC rolls month 12 into January of the next year.
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
}

type Eb = ExpressionBuilder<DB, 'call_logs'>

/**
 * Rows of one scope. A namespace value matches itself and every name that starts with value + '.',
 * unless `exact` is set: then it matches that name only.
 */
function scopeFilter(eb: Eb, scope: Scope): Expression<SqlBool> {
  if (scope.type === 'all') return sql<SqlBool>`1 = 1`
  if (scope.value === null) throw new Error(`scope '${scope.type}' needs a value`)
  const column = SCOPE_COLUMN[scope.type]
  // An owner's rows: their agents' calls (owner_id), and their own calls, which have no owner_id and carry their user id as actor_id.
  if (scope.type === 'owner') return eb.or([eb('owner_id', '=', scope.value), eb.and([eb('actor_id', '=', scope.value), eb('owner_id', 'is', null)])])
  if (scope.type !== 'namespace' || scope.exact) return eb(column, '=', scope.value)
  // substr instead of LIKE, so '_' and '%' in a name need no escaping.
  const prefix = `${scope.value}.`
  return eb.or([
    eb('namespace', '=', scope.value),
    sql<SqlBool>`substr(namespace, 1, ${Array.from(prefix).length}) = ${prefix}`,
  ])
}

const spendSum = (eb: Eb) => eb.fn.coalesce(eb.fn.sum('cost_usd'), sql.lit(0))
const callCount = (eb: Eb) => eb.fn.countAll()

export async function measure(db: Db, scope: Scope, metric: Metric, from: number, to: number): Promise<number> {
  let q = db.selectFrom('call_logs')
    .where('time', '>=', from).where('time', '<', to)
    .where((eb) => scopeFilter(eb, scope))
  if (metric === 'calls') q = q.where('status', 'in', COUNTED_STATUSES as ('ok' | 'failed' | 'aborted')[])
  const row = await q.select((eb) => (metric === 'spend' ? spendSum(eb) : callCount(eb)).as('value')).executeTakeFirst()
  return Number(row?.value ?? 0)
}

/** Spend or calls of one owner: their agents' calls plus their own calls. Alerts and caps both read an owner through this. */
export const measureOwner = (db: Db, owner: string, metric: Metric, from: number, to: number): Promise<number> =>
  measure(db, { type: 'owner', value: owner }, metric, from, to)

/** One value per distinct key of the column. Rows with a null key are left out. */
export async function measureEach(
  db: Db, type: Exclude<ScopeType, 'all'>, metric: Metric, from: number, to: number,
): Promise<Map<string, number>> {
  // For owners, a row with no owner_id counts for its actor (a human's own calls). Same row set as scopeFilter.
  const key = type === 'owner' ? sql<string | null>`COALESCE(owner_id, actor_id)` : sql<string | null>`${sql.ref(SCOPE_COLUMN[type])}`
  let q = db.selectFrom('call_logs')
    .where('time', '>=', from).where('time', '<', to)
    .where(key, 'is not', null)
  if (metric === 'calls') q = q.where('status', 'in', COUNTED_STATUSES as ('ok' | 'failed' | 'aborted')[])
  const rows = await q.groupBy(key)
    .select((eb) => [key.as('key'), (metric === 'spend' ? spendSum(eb) : callCount(eb)).as('value')])
    .execute()
  const out = new Map<string, number>()
  for (const r of rows) out.set(String(r.key), Number(r.value))
  return out
}

// Keys per query. 90 stays under the bind-parameter limit of every database (D1 100, SQLite 32766, Postgres 65535).
const FIRST_TIME_CHUNK = IN_LIST_CHUNK

/** The time of the oldest log row of each key, one grouped query per chunk of keys. Keys with no rows are absent. Never sends an empty list. */
export async function firstTimes(db: Db, type: 'namespace' | 'actor', keys: string[]): Promise<Map<string, number>> {
  const column = SCOPE_COLUMN[type]
  const out = new Map<string, number>()
  for (let i = 0; i < keys.length; i += FIRST_TIME_CHUNK) {
    const chunk = keys.slice(i, i + FIRST_TIME_CHUNK)
    const rows = await db.selectFrom('call_logs').where(column, 'in', chunk).groupBy(column)
      .select((eb) => [eb.ref(column).as('key'), eb.fn.min('time').as('first')]).execute()
    for (const r of rows) if (r.first != null) out.set(String(r.key), Number(r.first))
  }
  return out
}

/** The biggest keys inside a scope, by spend (default) or by call count, then by key. A null key is left out. */
export async function topBy(
  db: Db, scope: Scope, column: 'namespace' | 'actor_id', from: number, to: number, limit: number,
  order: 'spend' | 'calls' = 'spend',
): Promise<{ key: string; spend: number; calls: number }[]> {
  const counted = sql.join(COUNTED_STATUSES.map((s) => sql.lit(s)))
  const rows = await db.selectFrom('call_logs')
    .where('time', '>=', from).where('time', '<', to)
    .where(column, 'is not', null)
    .where((eb) => scopeFilter(eb, scope))
    .groupBy(column)
    .select((eb) => [
      eb.ref(column).as('key'),
      spendSum(eb).as('spend'),
      sql<number>`COALESCE(SUM(CASE WHEN status IN (${counted}) THEN 1 ELSE 0 END), 0)`.as('calls'),
    ])
    .$call((q) => (order === 'calls' ? q.orderBy('calls', 'desc').orderBy('spend', 'desc') : q.orderBy('spend', 'desc').orderBy('calls', 'desc')))
    .orderBy('key', 'asc')
    .limit(limit)
    .execute()
  return rows.map((r) => ({ key: String(r.key), spend: Number(r.spend), calls: Number(r.calls) }))
}

/** Spend of one gateway token from `from` until now. */
export async function tokenSpend(db: Db, tokenId: string, from: number): Promise<number> {
  const row = await db.selectFrom('call_logs')
    .where('token_id', '=', tokenId).where('time', '>=', from)
    .select((eb) => spendSum(eb).as('value'))
    .executeTakeFirst()
  return Number(row?.value ?? 0)
}
