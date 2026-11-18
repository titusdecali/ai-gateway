import type { Deps } from '../pipeline'
import { fail } from '../errors'
import type { AdminApp } from './app'
import { DEFAULT_LIMIT, filterValues, getLog, hasMoreThan, listLogs, MAX_LIMIT, overview, parseFilter, type LogListRow } from './reports'
import { requireRole } from './session'

/** One CSV download holds at most this many rows. */
export const MAX_CSV_ROWS = 100_000
/** People listed by GET /people. Enough for any team that runs one gateway; the list is for names only. */
export const MAX_PEOPLE = 500
/** Rows read from the database per step while the CSV streams. */
const CSV_CHUNK_ROWS = 1000

const CSV_COLUMNS = [
  'id', 'time', 'status', 'request_id', 'namespace', 'tier', 'purpose', 'actor_type', 'actor_id', 'owner_id', 'token_id',
  'provider', 'provider_key_label', 'model', 'latency_ms', 'attempt_count', 'rule_id', 'rule_hits',
  'input_tokens', 'output_tokens', 'cached_tokens', 'cost_usd', 'cost_source', 'error_code',
] as const satisfies readonly (keyof LogListRow)[]

/** RFC 4180 quoting. A text cell that starts with = + - @ tab or CR gets a leading apostrophe, so a spreadsheet does not run it as a formula. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  let text = String(value)
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

const parseJson = (text: string | null): unknown => {
  if (text === null) return null
  try { return JSON.parse(text) } catch { return null }
}

const withParsedHits = (r: LogListRow) => ({ ...r, rule_hits: parseJson(r.rule_hits) })

/** Logs and dashboard numbers. Viewers and up. `csvRowCap` is for tests. */
export function reportRoutes(deps: Deps, opts: { csvRowCap?: number } = {}): (app: AdminApp) => void {
  const csvRowCap = opts.csvRowCap ?? MAX_CSV_ROWS
  const filterOf = (query: Record<string, string>) => parseFilter(query, deps.now())

  return (app) => {
    const viewer = requireRole(deps, 'viewer')

    app.get('/logs', viewer, async (c) => {
      const query = c.req.query()
      const f = filterOf(query)
      const raw = query.limit
      const limit = raw === undefined || raw === '' ? DEFAULT_LIMIT : Number(raw)
      if (!/^\d+$/.test(raw ?? '0') || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw fail('invalid_input', `"limit" must be a whole number from 1 to ${MAX_LIMIT}.`, 'Change the value and try again.')
      }
      const page = await listLogs(deps.db, f, limit, query.cursor || undefined)
      return c.json({ rows: page.rows.map(withParsedHits), nextCursor: page.nextCursor })
    })

    app.get('/logs.csv', viewer, async (c) => {
      const f = filterOf(c.req.query())
      const truncated = await hasMoreThan(deps.db, f, csvRowCap)
      const encoder = new TextEncoder()
      let sent = 0
      let cursor: string | undefined
      let done = false
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (sent === 0 && cursor === undefined && !done) {
            controller.enqueue(encoder.encode(`${CSV_COLUMNS.join(',')}\r\n`))
            cursor = ''
          }
          if (done || sent >= csvRowCap) { controller.close(); return }
          const page = await listLogs(deps.db, f, Math.min(CSV_CHUNK_ROWS, csvRowCap - sent), cursor || undefined)
          const lines = page.rows.map((r) => `${CSV_COLUMNS.map((col) => csvCell(r[col])).join(',')}\r\n`)
          sent += page.rows.length
          if (lines.length > 0) controller.enqueue(encoder.encode(lines.join('')))
          if (page.nextCursor === null) done = true
          else cursor = page.nextCursor
          if (done || sent >= csvRowCap) controller.close()
        },
      })
      return c.body(stream, 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="gateway-logs.csv"',
        'cache-control': 'no-store',
        ...(truncated ? { 'x-gw-truncated': '1' } : {}),
      })
    })

    app.get('/logs/:id', viewer, async (c) => {
      const row = await getLog(deps.db, c.req.param('id'))
      if (!row) throw fail('not_found', 'No such log row.', 'Check the id.')
      return c.json({ ...row, attempts: parseJson(row.attempts) ?? [], metadata: parseJson(row.metadata), rule_hits: parseJson(row.rule_hits) })
    })

    app.get('/overview', viewer, async (c) => c.json(await overview(deps.db, filterOf(c.req.query()))))

    app.get('/filters', viewer, async (c) => c.json(await filterValues(deps.db, deps.now())))

    // Names for the user ids in logs and reports, so a viewer reads "Mira Okafor" and not an id.
    // Id and name only: no email, role, or state. Disabled people are listed too; their old calls still name them.
    app.get('/people', viewer, async (c) => {
      const rows = await deps.db.selectFrom('users').select(['id', 'name']).orderBy('name').orderBy('id').limit(MAX_PEOPLE).execute()
      return c.json({ people: rows })
    })
  }
}
