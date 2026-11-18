import { CliError } from './http.ts'
import type { Env, ExecResult } from './env.ts'

/**
 * The one ccusage version the importer runs. The parser below is written for its JSON, and a new
 * version may change the keys. This version was published on 2026-11-11, more than 7 days before
 * this pin, so a freshly published bad release is not pulled in.
 */
export const CCUSAGE_VERSION = '20.0.50'

export interface LocalRow {
  day: string
  tool: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
}

export interface Runner { file: string; args: string[] }

/** The first package runner that works: bunx, then pnpm dlx, then npx. Null when none does. */
export async function pickRunner(exec: Env['exec']): Promise<Runner | null> {
  const candidates: Runner[] = [{ file: 'bunx', args: [] }, { file: 'pnpm', args: ['dlx'] }, { file: 'npx', args: ['--yes'] }]
  for (const c of candidates) {
    try {
      const r: ExecResult = await exec(c.file, ['--version'])
      if (r.code === 0) return c
    } catch { /* the program is not installed */ }
  }
  return null
}

/** Runs `ccusage <tool> daily --json` for the range, and returns its parsed JSON. Dates are YYYY-MM-DD. */
export async function runCcusage(env: Env, runner: Runner, tool: string, since: string, until: string): Promise<unknown> {
  const compact = (d: string) => d.replaceAll('-', '')
  const args = [
    ...runner.args, `ccusage@${CCUSAGE_VERSION}`, tool, 'daily', '--json', '--breakdown',
    '--since', compact(since), '--until', compact(until), '--timezone', 'UTC',
  ]
  let r: ExecResult
  try { r = await env.exec(runner.file, args) } catch (e) {
    throw new CliError(`Could not run ${runner.file}.`, e instanceof Error ? e.message : '')
  }
  if (r.code !== 0) throw new CliError(`ccusage (${tool}) failed with exit code ${r.code}.`, r.stderr.trim().slice(0, 300))
  try { return JSON.parse(r.stdout) } catch { throw new CliError(`ccusage (${tool}) did not print JSON.`, 'Try `gw usage import --from-file <path>` with a saved file.') }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const validDay = (v: unknown): v is string =>
  typeof v === 'string' && DAY.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
// The gateway takes 1 to 100 characters with no control characters.
const validName = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 100 && !/[\u0000-\u001f\u007f]/.test(v)
const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const money = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** One per-model entry as a row, or null when a needed field is missing or wrong. Never guesses a value. */
function toRow(day: string, tool: string, model: unknown, e: unknown): LocalRow | null {
  if (!isObject(e) || !validName(model)) return null
  const cost = e.cost ?? e.costUSD ?? e.totalCost
  // A source with no cache counts (Codex may have none) leaves the key out. A key that is there must be valid.
  const cacheWrite = e.cacheCreationTokens ?? 0
  const cacheRead = e.cacheReadTokens ?? 0
  if (!whole(e.inputTokens) || !whole(e.outputTokens) || !whole(cacheWrite) || !whole(cacheRead) || !money(cost)) return null
  return { day, tool, model, inputTokens: e.inputTokens, outputTokens: e.outputTokens, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, costUsd: cost }
}

/**
 * Reads ccusage JSON. It takes the per-model breakdown of each day and turns it into rows.
 * Shapes read: `daily[]` rows with `modelBreakdowns[]`; `daily[]` rows with `period` and an
 * `agents[]` list (one tool each); and the older `data[]` rows with a `breakdown` map keyed by model.
 * `defaultTool` is the tool for rows that do not name one. Rows that cannot be read are counted in `skipped`.
 */
export function parseCcusage(json: unknown, defaultTool: string | null): { rows: LocalRow[]; skipped: number } {
  const list = isObject(json) ? (Array.isArray(json.daily) ? json.daily : Array.isArray(json.data) ? json.data : null) : null
  if (!list) throw new CliError('This is not ccusage daily JSON.', 'Expected a "daily" or "data" list. Make the file with `ccusage <claude|codex> daily --json --breakdown`.')
  const merged = new Map<string, LocalRow>()
  let skipped = 0
  const add = (row: LocalRow | null) => {
    if (!row) { skipped++; return }
    const key = JSON.stringify([row.day, row.tool, row.model])
    const have = merged.get(key)
    if (!have) { merged.set(key, row); return }
    have.inputTokens += row.inputTokens
    have.outputTokens += row.outputTokens
    have.cacheReadTokens += row.cacheReadTokens
    have.cacheWriteTokens += row.cacheWriteTokens
    have.costUsd += row.costUsd
  }

  for (const d of list) {
    const day = isObject(d) ? (d.date ?? d.period) : undefined
    if (!isObject(d) || !validDay(day)) { skipped++; continue }
    // Each group is a tool and its per-model entries as [model, entry] pairs.
    const groups: { tool: string | null; entries: [unknown, unknown][] }[] = []
    const pairs = (l: any[]): [unknown, unknown][] => l.map((e) => [e?.modelName ?? e?.model, e])
    if (Array.isArray(d.agents)) {
      for (const a of d.agents) {
        if (isObject(a) && Array.isArray(a.modelBreakdowns)) groups.push({ tool: typeof a.agent === 'string' ? a.agent : defaultTool, entries: pairs(a.modelBreakdowns) })
        else skipped++
      }
    } else if (Array.isArray(d.modelBreakdowns)) {
      groups.push({ tool: defaultTool, entries: pairs(d.modelBreakdowns) })
    } else if (isObject(d.breakdown)) {
      groups.push({ tool: defaultTool, entries: Object.entries(d.breakdown) })
    } else {
      skipped++ // No per-model detail, so the day cannot be split by model.
    }
    for (const g of groups) {
      for (const [model, e] of g.entries) add(g.tool !== null && validName(g.tool) ? toRow(day, g.tool, model, e) : null)
    }
  }
  const rows = [...merged.values()]
  // Adding floating point costs can leave noise such as 0.30000000000000004.
  for (const r of rows) r.costUsd = Math.round(r.costUsd * 1e6) / 1e6
  return { rows, skipped }
}
