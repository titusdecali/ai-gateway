// One real call through a local gateway, for docs/first-real-run.md section 1 (OpenRouter).
// It starts a gateway on a fresh SQLite database, makes the owner, saves the OpenRouter key from
// OPENROUTER_API_KEY, updates the model list, allows the free models, and sends one plain call
// and one streamed call to the free tier. Free models only, so it costs nothing.
//
//   OPENROUTER_API_KEY=... node scripts/real-run.mjs
//
// The key goes to the local gateway and to OpenRouter only. It is never printed.

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { webcrypto } from 'node:crypto'

const ROOT = resolve(import.meta.dirname, '..')
const PORT = 8795
const BASE = `http://localhost:${PORT}`
const key = process.env.OPENROUTER_API_KEY
if (!key) { console.error('Set OPENROUTER_API_KEY.'); process.exit(1) }

const tmp = mkdtempSync(join(tmpdir(), 'gw-real-'))
const env = { ...process.env, DATABASE_URL: `sqlite:${join(tmp, 'real.db')}`, GW_MASTER_KEY: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'), PORT: String(PORT) }
delete env.OPENROUTER_API_KEY
const gw = spawn('pnpm', ['exec', 'tsx', 'src/server.ts'], { cwd: join(ROOT, 'packages/gateway'), env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
gw.stdout.on('data', (d) => { log += d }); gw.stderr.on('data', (d) => { log += d })
const done = (code) => { gw.kill(); rmSync(tmp, { recursive: true, force: true }); process.exit(code) }

for (let i = 0; i < 80; i++) { try { if ((await fetch(`${BASE}/healthz`)).ok) break } catch {} await new Promise((r) => setTimeout(r, 250)) }

let cookie = ''
async function admin(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${BASE}/admin/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-gw-csrf': '1', cookie }, body: body === undefined ? undefined : JSON.stringify(body) })
  const set = res.headers.getSetCookie().find((c) => c.startsWith('gw_session='))
  if (set) cookie = set.split(';')[0]
  const json = await res.json().catch(() => null)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`)
  return json
}
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failed++ }
let failed = 0

try {
  await admin('/setup', { name: 'Real run', email: 'real@example.com', password: 'real-run-password-1' })
  await admin('/keys', { provider: 'openrouter', label: 'OpenRouter key', secret: key })
  const sync = await admin('/sync', {})
  check(sync.providers.openrouter?.ok === true, `model list updated from OpenRouter (${sync.providers.openrouter?.added ?? 0} models)`)
  const { models } = await admin('/models')
  const free = models.filter((m) => m.isFree)
  check(free.length > 0, `${free.length} free models listed`)
  for (const m of free.slice(0, 20)) await admin(`/models/${m.id.split('/').map(encodeURIComponent).join('/')}/status`, { status: 'active' })
  await admin('/namespaces', { name: 'real-run' })
  const me = await admin('/me')
  const token = await admin('/tokens', { label: 'real run', actorType: 'human', actorId: me.user.id, allowedNamespaces: ['real-run'] })

  const call = async (body, path = '/v1/run', headers = {}) => fetch(`${BASE}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  const r1 = await call({ envelope_version: '1', namespace: 'real-run', tier: 'free', request_id: crypto.randomUUID(), input: { messages: [{ role: 'user', content: 'Say hello in five words.' }], max_output_tokens: 40 } })
  const b1 = await r1.json()
  check(r1.ok && typeof b1.output?.text === 'string' && b1.output.text.length > 0, `plain call answered by ${b1.model ?? '?'}: ${JSON.stringify(b1.output?.text ?? b1.error)}`)
  check(r1.ok && b1.usage?.input_tokens > 0, `usage counted (${b1.usage?.input_tokens} in, ${b1.usage?.output_tokens} out, $${b1.usage?.cost_usd})`)

  const r2 = await call({ model: null, messages: [{ role: 'user', content: 'Count from 1 to 5.' }], stream: true, max_tokens: 40 }, '/v1/chat/completions', { 'x-gw-namespace': 'real-run', 'x-gw-tier': 'free', 'x-gw-request-id': crypto.randomUUID() })
  const text = await r2.text()
  check(r2.ok && text.includes('data:') && text.includes('[DONE]'), `streamed call finished (${text.split('data:').length - 1} events)`)

  await new Promise((r) => setTimeout(r, 800))
  const logs = await admin('/logs?limit=10')
  const rows = logs.rows ?? []
  check(rows.filter((r) => r.status === 'ok').length >= 2, `${rows.length} log rows, ${rows.filter((r) => r.status === 'ok').length} answered`)
  check(rows.every((r) => r.cost_source === 'provider_reported' || r.cost_source === 'computed'), `cost source on every row: ${[...new Set(rows.map((r) => r.cost_source))].join(', ')}`)
  check(!log.includes(key), 'the key never appears in the gateway log')
} catch (e) {
  console.error(String(e.message ?? e).replaceAll(key, '<key>'))
  failed++
}
done(failed === 0 ? 0 : 1)
