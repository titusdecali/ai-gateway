import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Env, ExecResult } from '../src/env.ts'
import { saveConfig } from '../src/config.ts'

export const NOW = Date.UTC(2026, 10, 19, 12, 0, 0)
export const URL_BASE = 'https://gw.test'
export const SESSION = 'gws_SESSIONSECRET'

export interface Seen { origin: string; method: string; path: string; headers: Headers; body: any }
type Handler = (seen: Seen) => Response
export const json = (body: unknown, status = 200): Handler => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Throws on every call — for simulating a network failure. */
export const fail = (): never => { throw new Error('fetch failed') }

/**
 * routes: "METHOD /path" (the query string is part of the path). A list answers one entry per call; the last one repeats.
 */
export function makeEnv(routes: Record<string, Handler | Handler[]> = {}, extra: Partial<Env> = {}) {
  const out: string[] = []
  const err: string[] = []
  const calls: Seen[] = []
  const sleeps: number[] = []
  const opened: string[] = []
  const counts: Record<string, number> = {}
  const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input))
    const method = init?.method ?? 'GET'
    const path = u.pathname + u.search
    const seen: Seen = { origin: u.origin, method, path, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(seen)
    const key = `${method} ${path}`
    const r = routes[key]
    if (!r) return new Response(JSON.stringify({ error: { code: 'not_found', message: `no route ${key}`, fix: 'test' } }), { status: 404 })
    const i = counts[key] = (counts[key] ?? -1) + 1
    const h = Array.isArray(r) ? r[Math.min(i, r.length - 1)]! : r
    return h(seen)
  }) as typeof fetch
  const env: Env = {
    fetch: fetchFake,
    configDir: join(mkdtempSync(join(tmpdir(), 'gw-cli-')), 'ai-gateway'),
    openBrowser: (u) => { opened.push(u) },
    exec: async () => { throw new Error('exec was not expected') },
    stdout: (t) => { out.push(t) },
    stderr: (t) => { err.push(t) },
    now: () => NOW,
    sleep: async (ms) => { sleeps.push(ms) },
    ...extra,
  }
  return { env, out: () => out.join(''), err: () => err.join(''), calls, sleeps, opened }
}

export function signIn(env: Env, over: Partial<{ url: string; session: string; expiresAt: number }> = {}) {
  saveConfig(env.configDir, { url: URL_BASE, session: SESSION, expiresAt: NOW + 3_600_000, user: { email: 'a@example.com', role: 'engineer' }, ...over })
}

export const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' })
