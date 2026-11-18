import { sql } from 'kysely'
import { z } from 'zod'
import { insertRowsPerStatement } from '../db/d1'
import type { Db } from '../db/types'

// Usage that a machine reports for its local coding agents. The gateway does not measure it, so it
// is kept in its own table and never counted in spend totals, caps, or alerts.

export const MAX_ROWS_PER_POST = 2000
/** One read returns at most this many rows. The totals still cover every row in the range. */
export const MAX_LOCAL_ROWS = 10_000
/** How far back a reported day may be. Same as the longest report span. */
export const MAX_DAYS_BACK = 400
/** Largest value of a 32-bit INTEGER column, which Postgres uses. A count above it is not a real day of use. */
const MAX_COUNT = 2_147_483_647
/** Bound for a cost in dollars. Stops a typo from filling a column with a huge number. */
const MAX_COST_USD = 1_000_000_000
/** Rows written per statement. 200 rows x 11 columns stays far under the bind-parameter limit of both databases. */
const WRITE_CHUNK = 200
/** Lines the overview shows. */
export const OVERVIEW_LINES = 10
/** Stored in `source` for rows that came from `gw usage import`. */
export const SOURCE_CLI = 'cli'
const DAY_MS = 86_400_000

const text = z.string().min(1).max(100).regex(/^[^\x00-\x1f\x7f]*$/, 'must not hold control characters')
const count = z.number().int().min(0).max(MAX_COUNT)

/** The UTC day, YYYY-MM-DD, of a time in milliseconds. */
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

const isRealDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && dayOf(Date.parse(`${day}T00:00:00Z`)) === day

/** The body of POST /usage/local, checked against the clock. */
export const localUsageBody = (now: number) => z.strictObject({
  rows: z.array(z.strictObject({
    day: z.string().refine(isRealDay, 'must be a real date as YYYY-MM-DD')
      .refine((d) => d <= dayOf(now), 'must not be in the future')
      .refine((d) => d >= dayOf(now - MAX_DAYS_BACK * DAY_MS), `must not be older than ${MAX_DAYS_BACK} days`),
    tool: text, model: text,
    inputTokens: count, outputTokens: count, cacheReadTokens: count, cacheWriteTokens: count,
    costUsd: z.number().min(0).max(MAX_COST_USD),
  })).min(1).max(MAX_ROWS_PER_POST),
})
export type LocalUsageInput = z.infer<ReturnType<typeof localUsageBody>>['rows'][number]

/**
 * Stores the rows for one user. A row with the same day, tool, and model replaces the old one.
 * Two rows with the same key in one request keep the last. `stored` counts distinct rows;
 * `replaced` counts those that were there already.
 */
export async function storeLocalUsage(db: Db, userId: string, rows: LocalUsageInput[], now: number): Promise<{ stored: number; replaced: number }> {
  const byKey = new Map<string, LocalUsageInput>()
  for (const r of rows) byKey.set(JSON.stringify([r.day, r.tool, r.model]), r)
  const unique = [...byKey.values()]
  if (unique.length === 0) return { stored: 0, replaced: 0 }
  const days = unique.map((r) => r.day).sort()
  const have = await db.selectFrom('local_usage').select(['day', 'tool', 'model'])
    .where('user_id', '=', userId).where('day', '>=', days[0]!).where('day', '<=', days[days.length - 1]!).execute()
  const had = new Set(have.map((r) => JSON.stringify([r.day, r.tool, r.model])))
  const replaced = unique.filter((r) => had.has(JSON.stringify([r.day, r.tool, r.model]))).length
  // 11 columns per row. D1 binds at most 100 values per statement, so it takes 9 rows at a time.
  const perInsert = insertRowsPerStatement(db, 11, WRITE_CHUNK)
  for (let i = 0; i < unique.length; i += perInsert) {
    await db.insertInto('local_usage').values(unique.slice(i, i + perInsert).map((r) => ({
      user_id: userId, day: r.day, tool: r.tool, model: r.model,
      input_tokens: r.inputTokens, output_tokens: r.outputTokens, cache_read_tokens: r.cacheReadTokens, cache_write_tokens: r.cacheWriteTokens,
      cost_usd: r.costUsd, source: SOURCE_CLI, reported_at: now,
    }))).onConflict((oc) => oc.columns(['user_id', 'day', 'tool', 'model']).doUpdateSet((eb) => ({
      input_tokens: eb.ref('excluded.input_tokens'), output_tokens: eb.ref('excluded.output_tokens'),
      cache_read_tokens: eb.ref('excluded.cache_read_tokens'), cache_write_tokens: eb.ref('excluded.cache_write_tokens'),
      cost_usd: eb.ref('excluded.cost_usd'), source: eb.ref('excluded.source'), reported_at: eb.ref('excluded.reported_at'),
    }))).execute()
  }
  return { stored: unique.length, replaced }
}

export interface LocalUsageRange { fromDay: string; toDay: string; user?: string }

const num = (v: unknown) => Number(v ?? 0)

/** Rows in the day range (both days included), with totals over the whole range. */
export async function listLocalUsage(db: Db, r: LocalUsageRange) {
  const base = () => {
    let q = db.selectFrom('local_usage').where('day', '>=', r.fromDay).where('day', '<=', r.toDay)
    if (r.user) q = q.where('user_id', '=', r.user)
    return q
  }
  const [rows, t] = await Promise.all([
    base().leftJoin('users', 'users.id', 'local_usage.user_id')
      .select(['local_usage.user_id', 'users.name', 'day', 'tool', 'model', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'cost_usd', 'source', 'reported_at'])
      .orderBy('day', 'desc').orderBy('local_usage.user_id').orderBy('tool').orderBy('model')
      .limit(MAX_LOCAL_ROWS + 1).execute(),
    base().select((eb) => [
      eb.fn.countAll().as('rows'), eb.fn.coalesce(eb.fn.sum('input_tokens'), sql.lit(0)).as('input'), eb.fn.coalesce(eb.fn.sum('output_tokens'), sql.lit(0)).as('output'),
      eb.fn.coalesce(eb.fn.sum('cache_read_tokens'), sql.lit(0)).as('cache_read'), eb.fn.coalesce(eb.fn.sum('cache_write_tokens'), sql.lit(0)).as('cache_write'),
      eb.fn.coalesce(eb.fn.sum('cost_usd'), sql.lit(0)).as('cost'),
    ]).executeTakeFirst(),
  ])
  return {
    rows: rows.slice(0, MAX_LOCAL_ROWS).map((x) => ({
      day: x.day, user: x.user_id, userName: x.name ?? x.user_id, tool: x.tool, model: x.model,
      inputTokens: x.input_tokens, outputTokens: x.output_tokens, cacheReadTokens: x.cache_read_tokens, cacheWriteTokens: x.cache_write_tokens,
      costUsd: x.cost_usd, source: x.source, reportedAt: x.reported_at,
    })),
    truncated: rows.length > MAX_LOCAL_ROWS,
    totals: { rows: num(t?.rows), inputTokens: num(t?.input), outputTokens: num(t?.output), cacheReadTokens: num(t?.cache_read), cacheWriteTokens: num(t?.cache_write), costUsd: num(t?.cost) },
  }
}

export interface LocalUsageLine { user: string; tool: string; model: string; costUsd: number; inputTokens: number; outputTokens: number }

/** The lines with the highest reported cost in the day range. For the overview. */
export async function topLocalUsage(db: Db, fromMs: number, toMs: number): Promise<LocalUsageLine[]> {
  // `to` is not included, so the last day is the one that holds the millisecond before it.
  const rows = await db.selectFrom('local_usage').where('day', '>=', dayOf(fromMs)).where('day', '<=', dayOf(toMs - 1))
    .groupBy(['user_id', 'tool', 'model'])
    .select((eb) => [
      'user_id', 'tool', 'model', eb.fn.sum('cost_usd').as('cost'), eb.fn.sum('input_tokens').as('input'), eb.fn.sum('output_tokens').as('output'),
    ])
    .orderBy('cost', 'desc').orderBy('user_id').orderBy('tool').orderBy('model').limit(OVERVIEW_LINES).execute()
  return rows.map((r) => ({ user: r.user_id, tool: r.tool, model: r.model, costUsd: num(r.cost), inputTokens: num(r.input), outputTokens: num(r.output) }))
}
