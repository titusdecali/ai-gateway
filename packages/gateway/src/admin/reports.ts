import { sql, type Expression, type ExpressionBuilder, type SqlBool } from 'kysely'
import type { CallLogRow, CallStatus, DB, Db } from '../db/types'
import { fail } from '../errors'
import { RULES_NAMESPACE } from '../rules/run'

// Every query here reads call_logs only. Aggregates use COALESCE and Number(), so SQLite and Postgres give the same answer.

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
/** Default look-back when `from` is not given. */
const DEFAULT_SPAN_MS = 7 * DAY_MS
/** The longest span one request may cover. Keeps scans bounded. */
export const MAX_SPAN_MS = 400 * DAY_MS
/** Spans up to this long are charted by hour. Longer spans are charted by day. */
const HOURLY_MAX_SPAN_MS = 2 * DAY_MS
const MAX_Q_LENGTH = 100
export const DEFAULT_LIMIT = 50
export const MAX_LIMIT = 200
/** Namespaces that get their own line in the chart. The rest are summed as "other". */
const SERIES_NAMESPACES = 8
const TOP_N = 10
/** Owners and providers are few. These caps only bound a bad case. */
const MAX_OWNERS = 100
const MAX_PROVIDERS = 50
/** The filter bar looks back this far, and lists at most this many values per field. */
const FILTER_LOOKBACK_MS = 90 * DAY_MS
const FILTER_LIST_CAP = 500

const STATUSES: readonly CallStatus[] = ['ok', 'rejected', 'failed', 'aborted']

export interface ReportFilter {
  from: number; to: number // from is included, to is not
  namespace?: string; namespaceExact?: string
  actor?: string; owner?: string; provider?: string; model?: string; tier?: string
  status?: CallStatus
  flagged: boolean
  q?: string
}

const bad = (message: string) => fail('invalid_input', message, 'Change the value and try again.')

function timeParam(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw === '') return undefined
  if (!/^\d{1,16}$/.test(raw)) throw bad(`"${name}" must be a time in milliseconds.`)
  return Number(raw)
}

/** Reads the shared filter from a query string. Throws invalid_input on a bad value. */
export function parseFilter(query: Record<string, string>, now: number): ReportFilter {
  const to = timeParam(query.to, 'to') ?? now + 1
  const from = timeParam(query.from, 'from') ?? to - DEFAULT_SPAN_MS
  if (from >= to) throw bad('"from" must be earlier than "to".')
  if (to - from > MAX_SPAN_MS) throw bad('The time span is longer than 400 days.')
  const text = (name: string): string | undefined => {
    const v = query[name]
    if (v === undefined || v === '') return undefined
    if (v.length > 200) throw bad(`"${name}" is too long.`)
    return v
  }
  const status = text('status')
  if (status !== undefined && !STATUSES.includes(status as CallStatus)) throw bad(`"status" must be one of ${STATUSES.join(', ')}.`)
  const q = text('q')
  if (q !== undefined && q.length > MAX_Q_LENGTH) throw bad(`"q" is longer than ${MAX_Q_LENGTH} characters.`)
  if (query.flagged !== undefined && query.flagged !== '' && query.flagged !== '1' && query.flagged !== '0') throw bad('"flagged" must be 1.')
  return {
    from, to, namespace: text('namespace'), namespaceExact: text('namespace_exact'),
    actor: text('actor'), owner: text('owner'), provider: text('provider'), model: text('model'), tier: text('tier'),
    status: status as CallStatus | undefined, flagged: query.flagged === '1', q,
  }
}

type Eb = ExpressionBuilder<DB, 'call_logs'>
/** auto: hide rule-check rows unless the filter names their namespace. only: just those rows, whatever namespace filter is set. */
type RuleRows = 'auto' | 'only'

/** One '!' escapes '%', '_' and '!' itself, so q is matched as plain text. */
const escapeLike = (v: string) => v.replace(/[!%_]/g, (ch) => `!${ch}`)

function where(eb: Eb, f: ReportFilter, rules: RuleRows = 'auto'): Expression<SqlBool> {
  const all: Expression<SqlBool>[] = [eb('time', '>=', f.from), eb('time', '<', f.to)]
  const namesRules = f.namespace === RULES_NAMESPACE || f.namespaceExact === RULES_NAMESPACE
  if (rules === 'only') {
    all.push(eb('namespace', '=', RULES_NAMESPACE))
  } else {
    if (!namesRules) all.push(eb.or([eb('namespace', 'is', null), eb('namespace', '<>', RULES_NAMESPACE)]))
    if (f.namespace !== undefined) {
      // substr instead of LIKE, so '_' and '%' in a name need no escaping.
      const prefix = `${f.namespace}.`
      all.push(eb.or([eb('namespace', '=', f.namespace), sql<SqlBool>`substr(namespace, 1, ${Array.from(prefix).length}) = ${prefix}`]))
    }
    if (f.namespaceExact !== undefined) all.push(eb('namespace', '=', f.namespaceExact))
  }
  if (f.actor !== undefined) all.push(eb('actor_id', '=', f.actor))
  // An owner's rows: their agents' calls, and their own calls (no owner_id, their user id as actor_id). Same as spend.ts.
  if (f.owner !== undefined) all.push(eb.or([eb('owner_id', '=', f.owner), eb.and([eb('actor_id', '=', f.owner), eb('owner_id', 'is', null)])]))
  if (f.provider !== undefined) all.push(eb('provider', '=', f.provider))
  if (f.model !== undefined) all.push(eb('model', '=', f.model))
  if (f.tier !== undefined) all.push(eb('tier', '=', f.tier))
  if (f.status !== undefined) all.push(eb('status', '=', f.status))
  if (f.flagged) all.push(eb.and([eb('rule_hits', 'is not', null), eb('rule_hits', '<>', '[]')]))
  if (f.q !== undefined) {
    const p = `%${escapeLike(f.q)}%`
    all.push(sql<SqlBool>`(lower(request_id) LIKE lower(CAST(${p} AS TEXT)) ESCAPE '!'
      OR lower(purpose) LIKE lower(CAST(${p} AS TEXT)) ESCAPE '!'
      OR lower(error_code) LIKE lower(CAST(${p} AS TEXT)) ESCAPE '!')`)
  }
  return eb.and(all)
}

// ---- Logs ----

/** Columns of a list row. The two big JSON columns are left out. */
export type LogListRow = Omit<CallLogRow, 'attempts' | 'metadata'>

const LIST_COLUMNS = [
  'id', 'time', 'latency_ms', 'status', 'request_id', 'namespace', 'tier', 'purpose',
  'actor_type', 'actor_id', 'owner_id', 'token_id', 'provider', 'provider_key_label', 'model',
  'attempt_count', 'rule_id', 'rule_hits', 'input_tokens', 'output_tokens', 'cached_tokens',
  'cost_usd', 'cost_source', 'error_code',
] as const satisfies readonly (keyof CallLogRow)[]

export const encodeCursor = (time: number, id: string) => btoa(`${time}.${id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function decodeCursor(cursor: string): { time: number; id: string } {
  const invalid = bad('The cursor is not valid.')
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid
  let text: string
  try { text = atob(cursor.replace(/-/g, '+').replace(/_/g, '/')) } catch { throw invalid }
  const m = /^(\d{1,16})\.(.+)$/.exec(text)
  if (!m) throw invalid
  return { time: Number(m[1]), id: m[2]! }
}

/** One page, newest first. `after` is a cursor from the previous page. */
export async function listLogs(db: Db, f: ReportFilter, limit: number, after?: string): Promise<{ rows: LogListRow[]; nextCursor: string | null }> {
  const cur = after === undefined ? null : decodeCursor(after)
  const rows = await db.selectFrom('call_logs').select(LIST_COLUMNS)
    .where((eb) => where(eb, f))
    .$call((q) => (cur ? q.where((eb) => eb.or([eb('time', '<', cur.time), eb.and([eb('time', '=', cur.time), eb('id', '<', cur.id)])])) : q))
    .orderBy('time', 'desc').orderBy('id', 'desc')
    .limit(limit + 1)
    .execute()
  const page = rows.slice(0, limit) as LogListRow[]
  const last = page[page.length - 1]
  return { rows: page, nextCursor: rows.length > limit && last ? encodeCursor(Number(last.time), last.id) : null }
}

export const getLog = (db: Db, id: string) => db.selectFrom('call_logs').selectAll().where('id', '=', id).executeTakeFirst()

// ---- Overview ----

const num = (v: unknown) => Number(v ?? 0)
const spendSum = (eb: Eb) => eb.fn.coalesce(eb.fn.sum('cost_usd'), sql.lit(0))
const countWhen = (cond: ReturnType<typeof sql>) => sql<number>`COALESCE(SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END), 0)`
const isError = sql`status IN ('failed', 'rejected')`
const isFallback = sql`attempt_count > 1`

export interface Overview {
  totals: { spend: number; calls: number; errors: number; fallbacks: number }
  series: { bucket: number; namespace: string; spend: number; calls: number }[]
  topNamespaces: { namespace: string; spend: number; calls: number }[]
  topActors: { actor: string; spend: number; calls: number }[]
  topModels: { model: string; spend: number; calls: number }[]
  agentsByOwner: { owner: string; email: string | null; spend: number; calls: number; agents: number }[]
  providers: { provider: string; calls: number; errors: number; fallbacks: number; errorRate: number; fallbackRate: number }[]
  ruleChecks: { spend: number; calls: number }
  localUsage: never[]
}

async function topBy(db: Db, f: ReportFilter, column: 'namespace' | 'actor_id' | 'model', limit: number) {
  const rows = await db.selectFrom('call_logs')
    .where((eb) => where(eb, f)).where(column, 'is not', null)
    .groupBy(column)
    .select((eb) => [eb.ref(column).as('key'), spendSum(eb).as('spend'), eb.fn.countAll().as('calls')])
    .orderBy('spend', 'desc').orderBy('calls', 'desc').orderBy('key', 'asc')
    .limit(limit).execute()
  return rows.map((r) => ({ key: String(r.key), spend: num(r.spend), calls: num(r.calls) }))
}

/** Rows grouped by time bucket. Integer division of the time works the same on both databases. */
async function series(db: Db, f: ReportFilter, topNames: string[]): Promise<Overview['series']> {
  if (topNames.length === 0) return []
  const size = f.to - f.from <= HOURLY_MAX_SPAN_MS ? HOUR_MS : DAY_MS
  // A literal, not a parameter: the same text must appear in SELECT and GROUP BY.
  const bucket = sql<number>`(time / ${sql.lit(size)}) * ${sql.lit(size)}`
  const named = await db.selectFrom('call_logs')
    .where((eb) => where(eb, f)).where('namespace', 'in', topNames)
    .groupBy([bucket, 'namespace'])
    .select((eb) => [bucket.as('bucket'), 'namespace', spendSum(eb).as('spend'), eb.fn.countAll().as('calls')])
    .execute()
  const other = await db.selectFrom('call_logs')
    .where((eb) => where(eb, f))
    .where((eb) => eb.or([eb('namespace', 'is', null), eb('namespace', 'not in', topNames)]))
    .groupBy(bucket)
    .select((eb) => [bucket.as('bucket'), spendSum(eb).as('spend'), eb.fn.countAll().as('calls')])
    .execute()
  const out = [
    ...named.map((r) => ({ bucket: num(r.bucket), namespace: String(r.namespace), spend: num(r.spend), calls: num(r.calls) })),
    ...other.map((r) => ({ bucket: num(r.bucket), namespace: 'other', spend: num(r.spend), calls: num(r.calls) })),
  ]
  return out.sort((a, b) => a.bucket - b.bucket || (a.namespace === 'other' ? 1 : 0) - (b.namespace === 'other' ? 1 : 0) || a.namespace.localeCompare(b.namespace))
}

async function agentsByOwner(db: Db, f: ReportFilter): Promise<Overview['agentsByOwner']> {
  const rows = await db.selectFrom('call_logs')
    .where((eb) => where(eb, f)).where('actor_type', '=', 'agent').where('owner_id', 'is not', null)
    .groupBy('owner_id')
    .select((eb) => ['owner_id', spendSum(eb).as('spend'), eb.fn.countAll().as('calls'), eb.fn.count('actor_id').distinct().as('agents')])
    .orderBy('spend', 'desc').orderBy('owner_id', 'asc')
    .limit(MAX_OWNERS).execute()
  if (rows.length === 0) return []
  const users = await db.selectFrom('users').select(['id', 'email']).where('id', 'in', rows.map((r) => String(r.owner_id))).execute()
  const email = new Map(users.map((u) => [u.id, u.email]))
  return rows.map((r) => ({ owner: String(r.owner_id), email: email.get(String(r.owner_id)) ?? null, spend: num(r.spend), calls: num(r.calls), agents: num(r.agents) }))
}

async function providers(db: Db, f: ReportFilter): Promise<Overview['providers']> {
  const rows = await db.selectFrom('call_logs')
    .where((eb) => where(eb, f)).where('provider', 'is not', null)
    .groupBy('provider')
    .select((eb) => ['provider', eb.fn.countAll().as('calls'), countWhen(isError).as('errors'), countWhen(isFallback).as('fallbacks')])
    .orderBy('provider', 'asc').limit(MAX_PROVIDERS).execute()
  return rows.map((r) => {
    const calls = num(r.calls), errors = num(r.errors), fallbacks = num(r.fallbacks)
    return { provider: String(r.provider), calls, errors, fallbacks, errorRate: calls ? errors / calls : 0, fallbackRate: calls ? fallbacks / calls : 0 }
  })
}

export async function overview(db: Db, f: ReportFilter): Promise<Overview> {
  const [t, namespaces, actors, models, owners, provs, rc] = await Promise.all([
    db.selectFrom('call_logs').where((eb) => where(eb, f))
      .select((eb) => [spendSum(eb).as('spend'), eb.fn.countAll().as('calls'), countWhen(isError).as('errors'), countWhen(isFallback).as('fallbacks')])
      .executeTakeFirst(),
    topBy(db, f, 'namespace', TOP_N), topBy(db, f, 'actor_id', TOP_N), topBy(db, f, 'model', TOP_N),
    agentsByOwner(db, f), providers(db, f),
    db.selectFrom('call_logs').where((eb) => where(eb, f, 'only')).select((eb) => [spendSum(eb).as('spend'), eb.fn.countAll().as('calls')]).executeTakeFirst(),
  ])
  return {
    totals: { spend: num(t?.spend), calls: num(t?.calls), errors: num(t?.errors), fallbacks: num(t?.fallbacks) },
    series: await series(db, f, namespaces.slice(0, SERIES_NAMESPACES).map((n) => n.key)),
    topNamespaces: namespaces.map((r) => ({ namespace: r.key, spend: r.spend, calls: r.calls })),
    topActors: actors.map((r) => ({ actor: r.key, spend: r.spend, calls: r.calls })),
    topModels: models.map((r) => ({ model: r.key, spend: r.spend, calls: r.calls })),
    agentsByOwner: owners, providers: provs,
    ruleChecks: { spend: num(rc?.spend), calls: num(rc?.calls) },
    localUsage: [],
  }
}

// ---- Filter bar ----

export async function filterValues(db: Db, now: number) {
  const since = now - FILTER_LOOKBACK_MS
  const distinct = async (column: 'namespace' | 'actor_id' | 'owner_id' | 'provider' | 'model') => {
    const rows = await db.selectFrom('call_logs').select(column).distinct()
      .where('time', '>=', since).where(column, 'is not', null)
      // Rule-check rows are not listed anywhere, so their namespace is not offered.
      .$call((q) => (column === 'namespace' ? q.where('namespace', '<>', RULES_NAMESPACE) : q))
      .orderBy(column, 'asc').limit(FILTER_LIST_CAP).execute()
    return rows.map((r) => String((r as Record<string, unknown>)[column]))
  }
  const [namespaces, actors, owners, providers, models] = await Promise.all([
    distinct('namespace'), distinct('actor_id'), distinct('owner_id'), distinct('provider'), distinct('model'),
  ])
  return { namespaces, actors, owners, providers, models }
}
