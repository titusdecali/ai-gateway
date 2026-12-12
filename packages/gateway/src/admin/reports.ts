import { sql, type Expression, type ExpressionBuilder, type SqlBool } from 'kysely'
import type { CallLogRow, CallStatus, DB, Db } from '../db/types'
import { inChunks } from '../db/d1'
import { fail } from '../errors'
import { topLocalUsage, type LocalUsageLine } from './local-usage'
import { RULES_NAMESPACE } from '../rules/run'
import { COUNTED_STATUSES } from '../spend'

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
/** The series key for calls with no namespace. A real namespace name is never empty. */
export const NO_NAMESPACE = ''
const TOP_N = 10
/** Owners and providers are few. These caps only bound a bad case. */
const MAX_OWNERS = 100
/** Owner ids per own-calls query. The filter binds up to a dozen more values, and D1 allows 100 in all. */
const OWN_CALLS_CHUNK = 50
const MAX_PROVIDERS = 50
/** The filter bar looks back this far, and lists at most this many values per field. */
export const FILTER_LOOKBACK_MS = 90 * DAY_MS
const FILTER_LIST_CAP = 500
/** The failed-attempts count reads at most this many rows, newest first. Their JSON is parsed in code. */
export const ATTEMPT_SCAN_CAP = 50_000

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
/**
 * auto: hide rule-check rows unless the filter names their namespace.
 * include: keep them, because spend limits count them.
 * only: just those rows, whatever namespace filter is set.
 */
type RuleRows = 'auto' | 'include' | 'only'

/** One '!' escapes '%', '_' and '!' itself, so q is matched as plain text. */
const escapeLike = (v: string) => v.replace(/[!%_]/g, (ch) => `!${ch}`)

function where(eb: Eb, f: ReportFilter, rules: RuleRows = 'auto'): Expression<SqlBool> {
  const all: Expression<SqlBool>[] = [eb('time', '>=', f.from), eb('time', '<', f.to)]
  const namesRules = f.namespace === RULES_NAMESPACE || f.namespaceExact === RULES_NAMESPACE
  if (rules === 'only') {
    all.push(eb('namespace', '=', RULES_NAMESPACE))
  } else {
    if (rules === 'auto' && !namesRules) all.push(eb.or([eb('namespace', 'is', null), eb('namespace', '<>', RULES_NAMESPACE)]))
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
// Same status list as spend.ts, so a dashboard call count equals an alert call count.
const isCounted = sql`status IN (${sql.join(COUNTED_STATUSES.map((v) => sql.lit(v)))})`
const callCount = () => countWhen(isCounted)
const isError = sql`status IN ('failed', 'rejected')`
const isFallback = sql`attempt_count > 1`

export interface Overview {
  totals: { spend: number; calls: number; errors: number; fallbacks: number; rejected: number; spendWithoutRuleChecks: number }
  series: { bucket: number; namespace: string; spend: number; calls: number }[]
  topNamespaces: { namespace: string; spend: number; calls: number }[]
  topActors: { actor: string; spend: number; calls: number }[]
  topModels: { model: string; spend: number; calls: number }[]
  agentsByOwner: { owner: string; email: string | null; spend: number; calls: number; agents: number; ownCalls: number; ownSpend: number }[]
  providers: {
    provider: string; calls: number; errors: number; fallbacks: number; errorRate: number; fallbackRate: number
    failedAttempts: number; attemptFailureRate: number
  }[]
  /** True when more rows had attempts than the scan cap, so failedAttempts counts only the newest rows. */
  attemptsSampled: boolean
  ruleChecks: { spend: number; calls: number }
  /** Reported by each machine. Not measured by the gateway, so it is not in totals, caps, or alerts. */
  localUsage: LocalUsageLine[]
  /**
   * The same filter over the span of equal length that ends where this one starts, for "vs previous".
   * `series` holds one row per time bucket, all namespaces together, in the same bucket size as `series` above.
   */
  previous: { from: number; to: number; totals: Overview['totals']; series: { bucket: number; spend: number; calls: number }[] }
}

async function totals(db: Db, f: ReportFilter): Promise<Overview['totals']> {
  const t = await db.selectFrom('call_logs').where((eb) => where(eb, f, 'include'))
    .select((eb) => [
      spendSum(eb).as('spend'), callCount().as('calls'), countWhen(isError).as('errors'), countWhen(isFallback).as('fallbacks'),
      countWhen(sql`status = 'rejected'`).as('rejected'),
      eb.fn.coalesce(sql<number>`SUM(CASE WHEN namespace = ${RULES_NAMESPACE} THEN 0 ELSE cost_usd END)`, sql.lit(0)).as('plain_spend'),
    ])
    .executeTakeFirst()
  return {
    spend: num(t?.spend), calls: num(t?.calls), errors: num(t?.errors), fallbacks: num(t?.fallbacks),
    rejected: num(t?.rejected), spendWithoutRuleChecks: num(t?.plain_spend),
  }
}

/** Spend and calls per time bucket for the whole filter. The bucket size follows the span, as in series(). */
async function totalSeries(db: Db, f: ReportFilter): Promise<Overview['previous']['series']> {
  const size = f.to - f.from <= HOURLY_MAX_SPAN_MS ? HOUR_MS : DAY_MS
  const bucket = sql<number>`(time / ${sql.lit(size)}) * ${sql.lit(size)}`
  const rows = await db.selectFrom('call_logs').where((eb) => where(eb, f))
    .groupBy(bucket)
    .select((eb) => [bucket.as('bucket'), spendSum(eb).as('spend'), callCount().as('calls')])
    .execute()
  return rows.map((r) => ({ bucket: num(r.bucket), spend: num(r.spend), calls: num(r.calls) })).sort((a, b) => a.bucket - b.bucket)
}

async function topBy(db: Db, f: ReportFilter, column: 'namespace' | 'actor_id' | 'model', limit: number, rules: RuleRows = 'auto') {
  const rows = await db.selectFrom('call_logs')
    .where((eb) => where(eb, f, rules)).where(column, 'is not', null)
    .groupBy(column)
    .select((eb) => [eb.ref(column).as('key'), spendSum(eb).as('spend'), callCount().as('calls')])
    .orderBy('spend', 'desc').orderBy('calls', 'desc').orderBy('key', 'asc')
    .limit(limit).execute()
  return rows.map((r) => ({ key: String(r.key), spend: num(r.spend), calls: num(r.calls) }))
}

/** Rows grouped by time bucket. Integer division of the time works the same on both databases. */
async function series(db: Db, f: ReportFilter, topNames: string[]): Promise<Overview['series']> {
  const size = f.to - f.from <= HOURLY_MAX_SPAN_MS ? HOUR_MS : DAY_MS
  // A literal, not a parameter: the same text must appear in SELECT and GROUP BY.
  const bucket = sql<number>`(time / ${sql.lit(size)}) * ${sql.lit(size)}`
  // No named namespace (every call lacks one): skip the IN list, which cannot be empty.
  const named = topNames.length === 0 ? [] : await db.selectFrom('call_logs')
    .where((eb) => where(eb, f)).where('namespace', 'in', topNames)
    .groupBy([bucket, 'namespace'])
    .select((eb) => [bucket.as('bucket'), 'namespace', spendSum(eb).as('spend'), callCount().as('calls')])
    .execute()
  const rest = (cond: (eb: Eb) => Expression<SqlBool>) => db.selectFrom('call_logs')
    .where((eb) => where(eb, f)).where(cond)
    .groupBy(bucket)
    .select((eb) => [bucket.as('bucket'), spendSum(eb).as('spend'), callCount().as('calls')])
    .execute()
  // Two more lines: namespaces past the named ones ('other'), and calls that carry no namespace (NO_NAMESPACE).
  const [other, none] = await Promise.all([
    topNames.length === 0 ? Promise.resolve([]) : rest((eb) => eb.and([eb('namespace', 'is not', null), eb('namespace', 'not in', topNames)])),
    rest((eb) => eb('namespace', 'is', null)),
  ])
  const last = (name: string) => (name === NO_NAMESPACE ? 2 : name === 'other' ? 1 : 0)
  const out = [
    ...named.map((r) => ({ bucket: num(r.bucket), namespace: String(r.namespace), spend: num(r.spend), calls: num(r.calls) })),
    ...other.map((r) => ({ bucket: num(r.bucket), namespace: 'other', spend: num(r.spend), calls: num(r.calls) })),
    ...none.map((r) => ({ bucket: num(r.bucket), namespace: NO_NAMESPACE, spend: num(r.spend), calls: num(r.calls) })),
  ]
  return out.sort((a, b) => a.bucket - b.bucket || last(a.namespace) - last(b.namespace) || a.namespace.localeCompare(b.namespace))
}

async function agentsByOwner(db: Db, f: ReportFilter): Promise<Overview['agentsByOwner']> {
  const rows = await db.selectFrom('call_logs')
    .where((eb) => where(eb, f, 'include')).where('actor_type', '=', 'agent').where('owner_id', 'is not', null)
    .groupBy('owner_id')
    .select((eb) => ['owner_id', spendSum(eb).as('spend'), callCount().as('calls'), eb.fn.count('actor_id').distinct().as('agents')])
    .orderBy('spend', 'desc').orderBy('owner_id', 'asc')
    .limit(MAX_OWNERS).execute()
  if (rows.length === 0) return []
  const ids = rows.map((r) => String(r.owner_id))
  // The owner's own calls: no owner_id, the owner's user id as actor_id. Same rows as the owner scope in spend.ts.
  // D1 binds at most 100 values per statement. The own-calls query also binds the filter, so its chunks are smaller.
  const users: { id: string; email: string }[] = []
  const own: { actor_id: string | null; spend: unknown; calls: unknown }[] = []
  for (const part of inChunks(ids)) users.push(...await db.selectFrom('users').select(['id', 'email']).where('id', 'in', part).execute())
  for (const part of inChunks(ids, OWN_CALLS_CHUNK)) {
    own.push(...await db.selectFrom('call_logs')
      .where((eb) => where(eb, f, 'include')).where('owner_id', 'is', null).where('actor_id', 'in', part)
      .groupBy('actor_id')
      .select((eb) => ['actor_id', spendSum(eb).as('spend'), callCount().as('calls')])
      .execute())
  }
  const email = new Map(users.map((u) => [u.id, u.email]))
  const ownBy = new Map(own.map((r) => [String(r.actor_id), r]))
  return rows.map((r) => {
    const id = String(r.owner_id)
    const o = ownBy.get(id)
    const ownSpend = num(o?.spend), ownCalls = num(o?.calls)
    return { owner: id, email: email.get(id) ?? null, spend: num(r.spend) + ownSpend, calls: num(r.calls) + ownCalls, agents: num(r.agents), ownCalls, ownSpend }
  }).sort((a, b) => b.spend - a.spend || a.owner.localeCompare(b.owner))
}

/** Failed attempts per provider, read from the attempts JSON of the newest rows. An attempt failed when its status is not 200 or it has an error. */
async function attemptStats(db: Db, f: ReportFilter, cap: number) {
  const rows = await db.selectFrom('call_logs').select('attempts')
    .where((eb) => where(eb, f)).where('attempts', 'is not', null).where('attempts', '<>', '[]')
    .orderBy('time', 'desc').orderBy('id', 'desc')
    .limit(cap + 1).execute() // one extra row tells us the cap was hit
  const stats = new Map<string, { total: number; failed: number }>()
  for (const row of rows.slice(0, cap)) {
    let list: unknown
    try { list = JSON.parse(row.attempts) } catch { continue }
    if (!Array.isArray(list)) continue
    for (const a of list) {
      if (!a || typeof a !== 'object' || typeof (a as { provider?: unknown }).provider !== 'string') continue
      const { provider, status, error } = a as { provider: string; status?: unknown; error?: unknown }
      const s = stats.get(provider) ?? { total: 0, failed: 0 }
      s.total += 1
      if (status !== 200 || error !== undefined) s.failed += 1
      stats.set(provider, s)
    }
  }
  return { stats, sampled: rows.length > cap }
}

async function providers(db: Db, f: ReportFilter, attemptScanCap: number): Promise<{ list: Overview['providers']; sampled: boolean }> {
  const [rows, att] = await Promise.all([
    db.selectFrom('call_logs')
      .where((eb) => where(eb, f)).where('provider', 'is not', null)
      .groupBy('provider')
      .select((eb) => ['provider', callCount().as('calls'), countWhen(isError).as('errors'), countWhen(isFallback).as('fallbacks')])
      .orderBy('provider', 'asc').limit(MAX_PROVIDERS).execute(),
    attemptStats(db, f, attemptScanCap),
  ])
  const byName = new Map(rows.map((r) => [String(r.provider), r]))
  // A provider that only failed (another one answered) has no rows of its own, but still gets a line.
  const names = [...new Set([...byName.keys(), ...att.stats.keys()])].sort().slice(0, MAX_PROVIDERS)
  const list = names.map((provider) => {
    const r = byName.get(provider)
    const calls = num(r?.calls), errors = num(r?.errors), fallbacks = num(r?.fallbacks)
    const a = att.stats.get(provider) ?? { total: 0, failed: 0 }
    return {
      provider, calls, errors, fallbacks, errorRate: calls ? errors / calls : 0, fallbackRate: calls ? fallbacks / calls : 0,
      failedAttempts: a.failed, attemptFailureRate: a.total ? a.failed / a.total : 0,
    }
  })
  return { list, sampled: att.sampled }
}

export async function overview(db: Db, f: ReportFilter, opts: { attemptScanCap?: number } = {}): Promise<Overview> {
  const span = f.to - f.from
  const before: ReportFilter = { ...f, from: f.from - span, to: f.from }
  const [t, namespaces, actors, models, owners, provs, rc, localUsage, prevTotals, prevSeries] = await Promise.all([
    totals(db, f),
    topBy(db, f, 'namespace', TOP_N), topBy(db, f, 'actor_id', TOP_N, 'include'), topBy(db, f, 'model', TOP_N),
    agentsByOwner(db, f), providers(db, f, opts.attemptScanCap ?? ATTEMPT_SCAN_CAP),
    db.selectFrom('call_logs').where((eb) => where(eb, f, 'only')).select((eb) => [spendSum(eb).as('spend'), callCount().as('calls')]).executeTakeFirst(),
    topLocalUsage(db, f.from, f.to),
    totals(db, before), totalSeries(db, before),
  ])
  return {
    totals: t,
    series: await series(db, f, namespaces.slice(0, SERIES_NAMESPACES).map((n) => n.key)),
    topNamespaces: namespaces.map((r) => ({ namespace: r.key, spend: r.spend, calls: r.calls })),
    topActors: actors.map((r) => ({ actor: r.key, spend: r.spend, calls: r.calls })),
    topModels: models.map((r) => ({ model: r.key, spend: r.spend, calls: r.calls })),
    agentsByOwner: owners, providers: provs.list, attemptsSampled: provs.sampled,
    ruleChecks: { spend: num(rc?.spend), calls: num(rc?.calls) },
    localUsage,
    previous: { from: before.from, to: before.to, totals: prevTotals, series: prevSeries },
  }
}

// ---- Grouped rows, for a question asked in the dashboard's Ask drawer (insights.ts) ----

export type GroupBy = 'day' | 'app' | 'caller' | 'owner' | 'model' | 'provider'
export type GroupMetric = 'spend' | 'calls' | 'errors'
export interface GroupRow { key: string; spend: number; calls: number; errors: number }

/**
 * Spend, calls and errors per app, caller, owner, model, provider or UTC day, largest `metric` first
 * (days: newest first). Same rows as the Overview's top lists: rule checks are left out unless named.
 * An owner is the agent's owner_id, or the person's own id for their own calls (as in where()).
 */
export async function grouped(db: Db, f: ReportFilter, by: GroupBy, metric: GroupMetric, limit: number): Promise<GroupRow[]> {
  const key = by === 'day' ? sql<number>`(time / ${sql.lit(DAY_MS)}) * ${sql.lit(DAY_MS)}`
    : by === 'owner' ? sql<string>`COALESCE(owner_id, actor_id)`
      : sql.ref(({ app: 'namespace', caller: 'actor_id', model: 'model', provider: 'provider' } as const)[by])
  const value = metric === 'spend' ? sql`spend` : metric === 'calls' ? sql`calls` : sql`errors`
  const rows = await db.selectFrom('call_logs').where((eb) => where(eb, f)).where(key, 'is not', null)
    .groupBy(key)
    .select((eb) => [key.as('key'), spendSum(eb).as('spend'), callCount().as('calls'), countWhen(isError).as('errors')])
    .$call((q) => (by === 'day' ? q.orderBy(key, 'desc') : q.orderBy(value, 'desc').orderBy(key, 'asc')))
    .limit(limit).execute()
  return rows.map((r) => ({ key: by === 'day' ? new Date(num(r.key)).toISOString().slice(0, 10) : String(r.key), spend: num(r.spend), calls: num(r.calls), errors: num(r.errors) }))
}

/** True when the filter matches more than `n` rows. The CSV route uses it to tell a cut export from a whole one. */
export async function hasMoreThan(db: Db, f: ReportFilter, n: number): Promise<boolean> {
  const row = await db.selectFrom('call_logs').select('id').where((eb) => where(eb, f))
    .orderBy('time', 'desc').orderBy('id', 'desc').limit(1).offset(n).executeTakeFirst()
  return row !== undefined
}

// ---- Filter bar ----

/** `since` defaults to the filter bar's look-back. Ask passes an earlier one for a question about an older range. */
export async function filterValues(db: Db, now: number, since = now - FILTER_LOOKBACK_MS) {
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
