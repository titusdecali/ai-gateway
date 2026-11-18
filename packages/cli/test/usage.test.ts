import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CCUSAGE_VERSION, parseCcusage, pickRunner } from '../src/ccusage.ts'
import type { ExecResult } from '../src/env.ts'
import { run } from '../src/main.ts'
import { json, makeEnv, ok, signIn } from './helpers.ts'

const bd = (modelName: string, n: number) => ({
  modelName, inputTokens: n, outputTokens: n * 2, cacheCreationTokens: n * 3, cacheReadTokens: n * 4, cost: n / 100,
})

// Shape 1: the standard daily report, with a model breakdown per day.
const SHAPE_STANDARD = {
  daily: [
    { date: '2026-11-17', inputTokens: 300, totalCost: 0.03, modelsUsed: ['m-a', 'm-b'], modelBreakdowns: [bd('m-a', 100), bd('m-b', 200)] },
    { date: '2026-11-18', inputTokens: 100, totalCost: 0.01, modelsUsed: ['m-a'], modelBreakdowns: [bd('m-a', 100)] },
  ],
  totals: { inputTokens: 400, totalCost: 0.04 },
}

// Shape 2: the unified report with --by-agent. Rows use "period", and each source has its own list.
const SHAPE_BY_AGENT = {
  daily: [{
    period: '2026-11-17', agent: 'all', totalCost: 0.3,
    agents: [
      { agent: 'claude', totalCost: 0.1, modelBreakdowns: [bd('claude-sonnet-4', 100)] },
      { agent: 'codex', totalCost: 0.2, modelBreakdowns: [bd('gpt-5', 200)] },
    ],
  }],
  totals: {},
}

// Shape 3: the older report: { type, data } with a "breakdown" map keyed by model and "costUSD".
const SHAPE_OLD = {
  type: 'daily',
  data: [{
    date: '2026-11-17', models: ['m-a', 'm-b'], costUSD: 0.03,
    breakdown: {
      'm-a': { inputTokens: 100, outputTokens: 200, cacheCreationTokens: 300, cacheReadTokens: 400, costUSD: 1 },
      'm-b': { inputTokens: 5, outputTokens: 6, cacheCreationTokens: 7, cacheReadTokens: 8, costUSD: 2 },
    },
  }],
  summary: {},
}

describe('parseCcusage', () => {
  it('reads the standard daily shape, one row per model', () => {
    const r = parseCcusage(SHAPE_STANDARD, 'claude')
    expect(r.skipped).toBe(0)
    expect(r.rows).toEqual([
      { day: '2026-11-17', tool: 'claude', model: 'm-a', inputTokens: 100, outputTokens: 200, cacheWriteTokens: 300, cacheReadTokens: 400, costUsd: 1 },
      { day: '2026-11-17', tool: 'claude', model: 'm-b', inputTokens: 200, outputTokens: 400, cacheWriteTokens: 600, cacheReadTokens: 800, costUsd: 2 },
      { day: '2026-11-18', tool: 'claude', model: 'm-a', inputTokens: 100, outputTokens: 200, cacheWriteTokens: 300, cacheReadTokens: 400, costUsd: 1 },
    ])
  })

  it('reads the by-agent shape and takes the tool from each agent', () => {
    const r = parseCcusage(SHAPE_BY_AGENT, null)
    expect(r.skipped).toBe(0)
    expect(r.rows.map((x) => [x.day, x.tool, x.model])).toEqual([['2026-11-17', 'claude', 'claude-sonnet-4'], ['2026-11-17', 'codex', 'gpt-5']])
  })

  it('reads the older shape with a breakdown map', () => {
    const r = parseCcusage(SHAPE_OLD, 'codex')
    expect(r.skipped).toBe(0)
    expect(r.rows).toEqual([
      { day: '2026-11-17', tool: 'codex', model: 'm-a', inputTokens: 100, outputTokens: 200, cacheWriteTokens: 300, cacheReadTokens: 400, costUsd: 1 },
      { day: '2026-11-17', tool: 'codex', model: 'm-b', inputTokens: 5, outputTokens: 6, cacheWriteTokens: 7, cacheReadTokens: 8, costUsd: 2 },
    ])
  })

  it('skips and counts rows that miss a needed field, and keeps the good ones', () => {
    const broken = {
      daily: [
        { date: 'yesterday', modelBreakdowns: [bd('m', 1)] }, // bad day: 1 skipped
        { date: '2026-11-17', modelBreakdowns: [
          bd('good', 1),
          { ...bd('no-output', 1), outputTokens: undefined }, // missing field
          { ...bd('no-cost', 1), cost: undefined },
          { ...bd('negative', 1), inputTokens: -5 },
          { ...bd('fraction', 1), inputTokens: 1.5 },
          { ...bd('', 1) }, // no model
          'not an object',
        ] },
        { date: '2026-11-18' }, // no breakdown, so no per-model rows: 1 skipped
        null,
      ],
    }
    const r = parseCcusage(broken, 'claude')
    expect(r.rows.map((x) => x.model)).toEqual(['good'])
    expect(r.skipped).toBe(1 + 5 + 1 + 1 + 1)
  })

  it('skips rows with no tool, and adds rows of the same day, tool and model', () => {
    const dup = { daily: [{ date: '2026-11-17', modelBreakdowns: [bd('m', 1), bd('m', 2)] }] }
    expect(parseCcusage(dup, null)).toMatchObject({ rows: [], skipped: 2 })
    const r = parseCcusage(dup, 'claude')
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0]).toMatchObject({ inputTokens: 3, outputTokens: 6 })
  })

  it('throws when the file has no known list at all', () => {
    expect(() => parseCcusage({ hello: 1 }, 'claude')).toThrow(/ccusage/)
    expect(() => parseCcusage('x', 'claude')).toThrow(/ccusage/)
  })
})

describe('pickRunner', () => {
  const execWith = (works: string[]) => {
    const asked: string[] = []
    const exec = async (file: string): Promise<ExecResult> => {
      asked.push(file)
      if (!works.includes(file)) throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
      return ok('1.0.0')
    }
    return { exec, asked }
  }

  it('prefers bunx, then pnpm dlx, then npx', async () => {
    const a = execWith(['bunx', 'pnpm', 'npx'])
    expect(await pickRunner(a.exec)).toEqual({ file: 'bunx', args: [] })
    const b = execWith(['pnpm', 'npx'])
    expect(await pickRunner(b.exec)).toEqual({ file: 'pnpm', args: ['dlx'] })
    expect(b.asked).toEqual(['bunx', 'pnpm'])
    const c = execWith(['npx'])
    expect(await pickRunner(c.exec)).toEqual({ file: 'npx', args: ['--yes'] })
  })

  it('treats a program that exits with an error as missing', async () => {
    const exec = async (file: string) => (file === 'bunx' ? { code: 1, stdout: '', stderr: '' } : ok())
    expect(await pickRunner(exec)).toEqual({ file: 'pnpm', args: ['dlx'] })
  })

  it('returns null when none exists', async () => {
    expect(await pickRunner(execWith([]).exec)).toBeNull()
  })

  it('pins one ccusage version', () => {
    expect(CCUSAGE_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

function writeJson(value: unknown): string {
  const file = join(mkdtempSync(join(tmpdir(), 'gw-usage-')), 'usage.json')
  writeFileSync(file, JSON.stringify(value))
  return file
}

const stored = json({ stored: 3, replaced: 1 })

describe('gw usage import', () => {
  it('reads --from-file and posts one row per day, tool and model', async () => {
    const t = makeEnv({ 'POST /admin/api/usage/local': stored })
    signIn(t.env)
    const file = writeJson(SHAPE_STANDARD)
    expect(await run(['usage', 'import', '--from-file', file, '--tool', 'claude'], t.env)).toBe(0)
    const post = t.calls.find((c) => c.path === '/admin/api/usage/local')!
    expect(post.method).toBe('POST')
    expect(post.headers.get('authorization')).toBe('Bearer gws_SESSIONSECRET')
    expect(post.body.rows).toHaveLength(3)
    expect(post.body.rows[0]).toEqual({
      day: '2026-11-17', tool: 'claude', model: 'm-a', inputTokens: 100, outputTokens: 200, cacheReadTokens: 400, cacheWriteTokens: 300, costUsd: 1,
    })
    expect(t.out()).toBe('')
    expect(t.err()).toMatch(/2 days/)
    expect(t.err()).toMatch(/3 rows/)
    expect(t.err()).toContain('$4.00')
    expect(t.err()).toMatch(/0 skipped/)
    expect(t.err()).toContain('stored 3')
  })

  it('does not post with --dry-run, and still prints the summary', async () => {
    const t = makeEnv()
    signIn(t.env)
    const file = writeJson(SHAPE_BY_AGENT)
    expect(await run(['usage', 'import', '--from-file', file, '--dry-run'], t.env)).toBe(0)
    expect(t.calls).toEqual([])
    expect(t.err()).toMatch(/1 days?/)
    expect(t.err()).toMatch(/2 rows/)
    expect(t.err()).toContain('dry run')
  })

  it('keeps only days inside --since and --until, and counts none of the rest', async () => {
    const t = makeEnv({ 'POST /admin/api/usage/local': stored })
    signIn(t.env)
    const file = writeJson(SHAPE_STANDARD)
    await run(['usage', 'import', '--from-file', file, '--tool', 'claude', '--since', '2026-11-18'], t.env)
    expect(t.calls[0]!.body.rows.map((r: { day: string }) => r.day)).toEqual(['2026-11-18'])
  })

  it('reports skipped rows in the summary', async () => {
    const t = makeEnv({ 'POST /admin/api/usage/local': stored })
    signIn(t.env)
    const file = writeJson({ daily: [{ date: '2026-11-17', modelBreakdowns: [bd('ok', 1), { ...bd('bad', 1), cost: undefined }] }] })
    await run(['usage', 'import', '--from-file', file, '--tool', 'codex'], t.env)
    expect(t.err()).toMatch(/1 skipped/)
    expect(t.calls[0]!.body.rows).toHaveLength(1)
  })

  it('posts nothing and says so when no row is usable', async () => {
    const t = makeEnv()
    signIn(t.env)
    const file = writeJson({ daily: [{ date: '2026-11-17' }] })
    expect(await run(['usage', 'import', '--from-file', file, '--tool', 'claude'], t.env)).toBe(0)
    expect(t.calls).toEqual([])
    expect(t.err()).toMatch(/0 rows/)
  })

  it('fails with a clear message for a file that is not JSON', async () => {
    const t = makeEnv()
    signIn(t.env)
    const file = join(mkdtempSync(join(tmpdir(), 'gw-usage-')), 'bad.json')
    writeFileSync(file, 'not json')
    expect(await run(['usage', 'import', '--from-file', file], t.env)).toBe(1)
    expect(t.err()).toContain('bad.json')
  })

  it('runs ccusage through the first runner found, for the last 7 days, once per tool', async () => {
    const execs: [string, string[]][] = []
    const exec = async (file: string, args: string[]): Promise<ExecResult> => {
      execs.push([file, args])
      if (file === 'bunx' && args[0] === '--version') throw new Error('ENOENT')
      if (args[0] === '--version') return ok('9.0.0')
      return ok(JSON.stringify(SHAPE_STANDARD))
    }
    const t = makeEnv({ 'POST /admin/api/usage/local': stored }, { exec })
    signIn(t.env)
    expect(await run(['usage', 'import'], t.env)).toBe(0)
    const runs = execs.filter(([, a]) => a.includes('--json'))
    expect(runs).toEqual([
      ['pnpm', ['dlx', `ccusage@${CCUSAGE_VERSION}`, 'claude', 'daily', '--json', '--breakdown', '--since', '20261113', '--until', '20261119', '--timezone', 'UTC']],
      ['pnpm', ['dlx', `ccusage@${CCUSAGE_VERSION}`, 'codex', 'daily', '--json', '--breakdown', '--since', '20261113', '--until', '20261119', '--timezone', 'UTC']],
    ])
    // The same rows come from both runs, but each tool is its own row.
    const post = t.calls.find((c) => c.path === '/admin/api/usage/local')!
    expect(post.body.rows.filter((r: { tool: string }) => r.tool === 'claude')).toHaveLength(3)
    expect(post.body.rows.filter((r: { tool: string }) => r.tool === 'codex')).toHaveLength(3)
  })

  it('runs one tool only with --tool, and uses the dates given', async () => {
    const execs: string[][] = []
    const exec = async (file: string, args: string[]): Promise<ExecResult> => {
      execs.push([file, ...args])
      return args[0] === '--version' ? ok('1') : ok(JSON.stringify(SHAPE_STANDARD))
    }
    const t = makeEnv({ 'POST /admin/api/usage/local': stored }, { exec })
    signIn(t.env)
    await run(['usage', 'import', '--tool', 'codex', '--since', '2026-11-01', '--until', '2026-11-10', '--dry-run'], t.env)
    const runs = execs.filter((e) => e.includes('--json'))
    expect(runs).toHaveLength(1)
    expect(runs[0]).toEqual(['bunx', `ccusage@${CCUSAGE_VERSION}`, 'codex', 'daily', '--json', '--breakdown', '--since', '20261101', '--until', '20261110', '--timezone', 'UTC'])
  })

  it('says what to do when no package runner exists', async () => {
    const exec = async (): Promise<ExecResult> => { throw new Error('ENOENT') }
    const t = makeEnv({}, { exec })
    signIn(t.env)
    expect(await run(['usage', 'import'], t.env)).toBe(1)
    expect(t.err()).toContain('--from-file')
  })

  it('fails when ccusage exits with an error', async () => {
    const exec = async (_f: string, args: string[]): Promise<ExecResult> =>
      args[0] === '--version' ? ok('1') : { code: 2, stdout: '', stderr: 'boom: no logs' }
    const t = makeEnv({}, { exec })
    signIn(t.env)
    expect(await run(['usage', 'import', '--tool', 'claude'], t.env)).toBe(1)
    expect(t.err()).toContain('boom: no logs')
  })

  it('prints the API message and fix for a refused import', async () => {
    const err = { error: { code: 'invalid_input', message: 'Row 3 has a future day.', fix: 'Check the date.' } }
    const t = makeEnv({ 'POST /admin/api/usage/local': json(err, 400) })
    signIn(t.env)
    const file = writeJson(SHAPE_STANDARD)
    expect(await run(['usage', 'import', '--from-file', file, '--tool', 'claude'], t.env)).toBe(1)
    expect(t.err()).toContain('Row 3 has a future day.')
    expect(t.err()).toContain('Check the date.')
  })

  it('sends rows in batches of at most 2000', async () => {
    const many = { daily: [{ date: '2026-11-17', modelBreakdowns: Array.from({ length: 2001 }, (_, i) => bd(`m${i}`, 1)) }] }
    const t = makeEnv({ 'POST /admin/api/usage/local': json({ stored: 1, replaced: 0 }) })
    signIn(t.env)
    await run(['usage', 'import', '--from-file', writeJson(many), '--tool', 'claude'], t.env)
    const posts = t.calls.filter((c) => c.method === 'POST')
    expect(posts.map((p) => p.body.rows.length)).toEqual([2000, 1])
  })
})
