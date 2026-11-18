import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { parseCcusage, pickRunner, runCcusage, type LocalRow } from '../ccusage.ts'
import type { Env } from '../env.ts'
import { admin, CliError, requireSession, UsageError } from '../http.ts'

export const USAGE_HELP = `Usage: gw usage import [options]

Usage commands:
  import   Send what your local coding agents used to the gateway.

Run \`gw usage import --help\` for the options.
`

export const USAGE_IMPORT_HELP = `Usage: gw usage import [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--tool claude|codex|all]
                       [--from-file <path>] [--dry-run]

Reads what Claude Code and Codex used on this machine, through ccusage, and sends
it to the gateway. The gateway shows it apart from measured spend. It is reported
by this machine. It is not counted in spend, caps, or alerts.
Sending the same day again replaces that day's rows.

Options:
  --since <date>      First day. Default: 6 days before today, so the last 7 days.
  --until <date>      Last day. Default: today (UTC).
  --tool <name>       claude, codex, or all. Default: all.
  --from-file <path>  Read a saved \`ccusage <tool> daily --json --breakdown\` file
                      instead of running ccusage. Use it on a machine with no
                      bunx, pnpm, or npx. Add --tool when the file is for one tool.
  --dry-run           Show the summary and send nothing.
  --help              Show this text.
`

// The gateway takes at most 2,000 rows in one request.
const BATCH = 2000
const DAY_MS = 86_400_000
const TOOLS = ['claude', 'codex'] as const

function isoDay(ms: number): string { return new Date(ms).toISOString().slice(0, 10) }

function checkDay(name: string, v: string): string {
  const ms = Date.parse(v + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(ms) || isoDay(ms) !== v) {
    throw new UsageError(`${name} "${v}" is not a date.`, 'Use YYYY-MM-DD, for example 2026-11-01.')
  }
  return v
}

export async function usageImport(argv: string[], env: Env): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { since: { type: 'string' }, until: { type: 'string' }, tool: { type: 'string' }, 'from-file': { type: 'string' }, 'dry-run': { type: 'boolean' } },
  })
  const today = isoDay(env.now())
  const until = checkDay('--until', values.until ?? today)
  const since = checkDay('--since', values.since ?? isoDay(env.now() - 6 * DAY_MS))
  if (since > until) throw new UsageError('--since is after --until.', 'Swap the dates.')
  const toolArg = values.tool ?? 'all'
  if (toolArg !== 'all' && !(TOOLS as readonly string[]).includes(toolArg)) throw new UsageError(`"${toolArg}" is not a tool.`, 'Use claude, codex, or all.')
  const dryRun = values['dry-run'] === true
  // Fail early on a missing session, before the slow ccusage run.
  const cfg = dryRun ? null : requireSession(env)

  let rows: LocalRow[] = []
  let skipped = 0
  const take = (r: { rows: LocalRow[]; skipped: number }) => { rows = rows.concat(r.rows); skipped += r.skipped }

  const file = values['from-file']
  if (file !== undefined) {
    let json: unknown
    try { json = JSON.parse(readFileSync(file, 'utf8')) } catch (e) {
      throw new CliError(`Could not read ${file} as JSON.`, e instanceof Error ? e.message : '')
    }
    take(parseCcusage(json, toolArg === 'all' ? null : toolArg))
  } else {
    const runner = await pickRunner(env.exec)
    if (!runner) throw new CliError('No package runner found: bunx, pnpm, and npx are all missing.', 'Install one of them, or save the ccusage JSON and use --from-file <path>.')
    for (const tool of toolArg === 'all' ? TOOLS : [toolArg]) take(parseCcusage(await runCcusage(env, runner, tool, since, until), tool))
  }

  rows = rows.filter((r) => r.day >= since && r.day <= until)
  const days = new Set(rows.map((r) => r.day)).size
  const cost = rows.reduce((s, r) => s + r.costUsd, 0)
  env.stderr(`Found ${days} days, ${rows.length} rows, $${cost.toFixed(2)} reported cost, ${skipped} skipped (a needed field was missing).\n`)

  if (dryRun) { env.stderr('This was a dry run. Nothing was sent.\n'); return }
  if (rows.length === 0) { env.stderr('Nothing to send.\n'); return }
  let stored = 0
  let replaced = 0
  for (let i = 0; i < rows.length; i += BATCH) {
    const r = await admin(env, cfg!, '/usage/local', { method: 'POST', body: { rows: rows.slice(i, i + BATCH) } })
    stored += Number(r.stored) || 0
    replaced += Number(r.replaced) || 0
  }
  env.stderr(`Sent. The gateway stored ${stored}, replaced ${replaced}.\n`)
}
