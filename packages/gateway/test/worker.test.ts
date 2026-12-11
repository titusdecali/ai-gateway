import { afterEach, expect, test, vi } from 'vitest'
import { openD1 } from '../src/db/d1'
import { migrateD1 } from '../src/db/migrate-d1'
import { createWorker, type WorkerEnv } from '../src/worker'
import { envMasterKey, newMasterKeyBase64 } from '../src/vault'
import { fixture, makeDeps, seed } from './helpers'
import { fakeD1 } from './fake-d1'

afterEach(() => { vi.restoreAllMocks() })

const okFetch = (async () => new Response(fixture('openrouter-chat.json'), { status: 200 })) as unknown as typeof fetch
const native = { envelope_version: '1', namespace: 'billing.invoice-summary', tier: 'fast-cheap', request_id: 'r1', input: { messages: [{ role: 'user', content: 'hi' }] } }

const FILES: Record<string, { body: string; type: string }> = {
  '/index.html': { body: '<!doctype html><title>dashboard</title>', type: 'text/html; charset=utf-8' },
  '/assets/app.js': { body: 'console.log(1)', type: 'text/javascript; charset=utf-8' },
}

function makeEnv(over: Partial<WorkerEnv> = {}) {
  const d1 = fakeD1()
  const assetsAsked: string[] = []
  const env: WorkerEnv = {
    DB: d1,
    ASSETS: { fetch: async (req: Request) => {
      const path = new URL(req.url).pathname
      assetsAsked.push(path)
      const f = FILES[path]
      return f ? new Response(f.body, { headers: { 'content-type': f.type } }) : new Response('not found', { status: 404 })
    } },
    GW_MASTER_KEY: newMasterKeyBase64(),
    ...over,
  }
  return { env, d1, assetsAsked }
}

/** A context that remembers what was passed to waitUntil. */
function makeCtx() {
  const waiting: Promise<unknown>[] = []
  return { ctx: { waitUntil: (p: Promise<unknown>) => { waiting.push(p) }, passThroughOnException() {} }, settle: () => Promise.all(waiting) }
}

/** Puts the standard test rows in the D1 database, using the same master key the worker will use. */
async function seedD1(env: WorkerEnv) {
  await migrateD1(env.DB)
  const { deps } = await makeDeps()
  return seed({ ...deps, db: openD1(env.DB), masterKey: await envMasterKey(env.GW_MASTER_KEY!) })
}

const call = (w: ReturnType<typeof createWorker>, env: WorkerEnv, ctx: ReturnType<typeof makeCtx>['ctx'], path: string, init?: RequestInit) =>
  w.fetch(new Request(`https://gw.example.com${path}`, init), env, ctx)

test('GET /healthz works on a new database, and applies the migrations', async () => {
  const { env, d1 } = makeEnv()
  const { ctx } = makeCtx()
  const res = await call(createWorker({ fetch: okFetch }), env, ctx, '/healthz')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true })
  expect(d1.raw.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'call_logs'").get()).toEqual({ n: 1 })
})

test('POST /v1/run makes a call and writes the log row after the answer', async () => {
  const { env } = makeEnv()
  const { token } = await seedD1(env)
  const { ctx, settle } = makeCtx()
  const res = await call(createWorker({ fetch: okFetch }), env, ctx, '/v1/run', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(native),
  })
  expect(res.status).toBe(200)
  const answer = (await res.json()) as any
  expect(answer.model).toBe('openrouter/anthropic/claude-haiku-5.5')
  expect(answer.output.text).toBeTypeOf('string')
  await settle()
  const rows = await openD1(env.DB).selectFrom('call_logs').select(['namespace', 'status', 'request_id']).execute()
  expect(rows).toEqual([{ namespace: 'billing.invoice-summary', status: 'ok', request_id: 'r1' }])
})

test('the provider call goes through the fetch it was given, not the global one', async () => {
  const { env } = makeEnv()
  const { token } = await seedD1(env)
  const seen: string[] = []
  const spy = (async (url: RequestInfo | URL) => { seen.push(String(url)); return new Response(fixture('openrouter-chat.json')) }) as unknown as typeof fetch
  const { ctx, settle } = makeCtx()
  await call(createWorker({ fetch: spy }), env, ctx, '/v1/run', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ...native, request_id: 'r9' }) })
  await settle()
  expect(seen).toEqual(['https://openrouter.ai/api/v1/chat/completions'])
})

test('the dashboard comes from the static assets binding, with security headers', async () => {
  const { env, assetsAsked } = makeEnv()
  const { ctx } = makeCtx()
  const w = createWorker({ fetch: okFetch })
  const page = await call(w, env, ctx, '/admin/some/page')
  expect(page.status).toBe(200)
  expect(await page.text()).toContain('<title>dashboard</title>')
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  const js = await call(w, env, ctx, '/admin/assets/app.js')
  expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
  expect(await js.text()).toBe('console.log(1)')
  expect((await call(w, env, ctx, '/admin/assets/missing.js')).status).toBe(404)
  expect(assetsAsked).toContain('/index.html')
  expect(assetsAsked).toContain('/assets/app.js')
})

test('a setup code is printed once while there is no user, and not again by the next copy', async () => {
  const logs: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
  const { env } = makeEnv({ PUBLIC_URL: 'https://gw.example.com' })
  const { ctx } = makeCtx()
  const first = createWorker({ fetch: okFetch })
  await call(first, env, ctx, '/healthz')
  await call(first, env, ctx, '/healthz')
  expect(logs.filter((l) => l.startsWith('Setup code: '))).toHaveLength(1)
  expect(logs.join('\n')).toContain('https://gw.example.com/admin')
  // A second copy of the Worker finds a live code and leaves it alone.
  await call(createWorker({ fetch: okFetch }), env, ctx, '/healthz')
  expect(logs.filter((l) => l.startsWith('Setup code: '))).toHaveLength(1)
})

test('no setup code is printed once a user exists', async () => {
  const logs: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
  const { env } = makeEnv()
  await seedD1(env)
  await call(createWorker({ fetch: okFetch }), env, makeCtx().ctx, '/healthz')
  expect(logs.filter((l) => l.startsWith('Setup code: '))).toEqual([])
})

test('scheduled runs the jobs', async () => {
  const { env } = makeEnv()
  await seedD1(env)
  const { ctx, settle } = makeCtx()
  await createWorker({ fetch: okFetch }).scheduled({ cron: '* * * * *', scheduledTime: Date.now() }, env, ctx)
  await settle()
  const runs = await openD1(env.DB).selectFrom('job_runs').select(['name', 'last_run']).execute()
  expect(runs.map((r) => r.name).sort()).toEqual(['alerts', 'catalog-sync', 'retention', 'retire-keys'])
  expect(runs.every((r) => r.last_run > 0)).toBe(true)
})

test('scheduled with no master key setting makes the key and runs the jobs', async () => {
  const errors: string[] = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')) })
  const { env } = makeEnv({ GW_MASTER_KEY: '' })
  const { ctx, settle } = makeCtx()
  await createWorker({ fetch: okFetch }).scheduled({ cron: '* * * * *', scheduledTime: Date.now() }, env, ctx)
  await settle()
  expect(errors.join('\n')).not.toContain('background jobs failed')
})

test('a bad setting gives a 500 that says where to look, and the log has the exact message', async () => {
  const errors: string[] = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')) })
  const { env } = makeEnv({ PUBLIC_URL: 'not a url' })
  const res = await call(createWorker({ fetch: okFetch }), env, makeCtx().ctx, '/healthz')
  expect(res.status).toBe(500)
  const body = await res.json() as any
  expect(body.error.code).toBe('internal_error')
  expect(JSON.stringify(body)).not.toContain(env.GW_MASTER_KEY)
  expect(errors.join('\n')).toContain('PUBLIC_URL must be')
})

test('with no master key setting, the gateway makes one key, keeps it in D1, and every copy uses it', async () => {
  const { env, d1 } = makeEnv({ GW_MASTER_KEY: undefined })
  const logs: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
  // Two copies of the Worker start at the same moment.
  const [a, b] = await Promise.all([call(createWorker({ fetch: okFetch }), env, makeCtx().ctx, '/healthz'), call(createWorker({ fetch: okFetch }), env, makeCtx().ctx, '/healthz')])
  expect([a.status, b.status]).toEqual([200, 200])
  const rows = await openD1(d1).selectFrom('instance').selectAll().execute()
  expect(rows).toHaveLength(1)
  expect(rows[0]!.master_key).toMatch(/^[A-Za-z0-9+/]{43}=$/)
  // The key is never printed.
  expect(logs.join('\n')).not.toContain(rows[0]!.master_key!)
})

test('a GW_MASTER_KEY setting is used, and no key is stored in D1', async () => {
  const { env, d1 } = makeEnv()
  expect((await call(createWorker({ fetch: okFetch }), env, makeCtx().ctx, '/healthz')).status).toBe(200)
  const rows = await openD1(d1).selectFrom('instance').selectAll().execute()
  expect(rows).toHaveLength(1)
  expect(rows[0]!.master_key).toBeNull()
})

test('a browser at the bare address goes to the dashboard; a program gets JSON', async () => {
  const { env } = makeEnv()
  const w = createWorker({ fetch: okFetch })
  const page = await w.fetch(new Request('https://gw.example.com/', { headers: { accept: 'text/html,application/xhtml+xml' } }), env, makeCtx().ctx)
  expect(page.status).toBe(302)
  expect(page.headers.get('location')).toBe('/admin')
  const api = await w.fetch(new Request('https://gw.example.com/', { headers: { accept: 'application/json' } }), env, makeCtx().ctx)
  expect(api.status).toBe(404)
})

test('SMTP_URL is ignored with a warning, because Workers cannot open SMTP connections', async () => {
  const warns: string[] = []
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { warns.push(a.map(String).join(' ')) })
  const { env } = makeEnv({ SMTP_URL: 'smtp://user:pass@mail.example.com:587' })
  const w = createWorker({ fetch: okFetch })
  expect((await call(w, env, makeCtx().ctx, '/healthz')).status).toBe(200)
  await call(w, env, makeCtx().ctx, '/healthz')
  expect(warns.filter((x) => x.includes('SMTP'))).toHaveLength(1)
  expect(warns.join('\n')).not.toContain('pass')
})

test('the EMAIL send_email binding sends the sign-in code through Cloudflare', async () => {
  const sent: unknown[] = []
  const { env } = makeEnv({ EMAIL: { send: async (m: unknown) => { sent.push(m) } }, EMAIL_FROM: 'AI Gateway <noreply@example.com>' })
  await seedD1(env)
  const w = createWorker({ fetch: okFetch })
  const state = await (await call(w, env, makeCtx().ctx, '/admin/api/state')).json() as { signIn: { emailDelivery: boolean } }
  expect(state.signIn.emailDelivery).toBe(true)
  const { ctx, settle } = makeCtx()
  const res = await call(w, env, ctx, '/admin/api/signin/email', { method: 'POST', headers: { 'content-type': 'application/json', 'x-gw-csrf': '1' }, body: JSON.stringify({ email: 'ada@example.com' }) })
  expect(res.status).toBe(200)
  await settle()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ from: { name: 'AI Gateway', email: 'noreply@example.com' }, to: ['ada@example.com'] })
  expect((sent[0] as { subject: string }).subject).toMatch(/Your sign-in code/)
})

test('the Worker bundle holds nothing that only runs on Node', async () => {
  const { build } = await import('esbuild')
  const result = await build({
    entryPoints: [new URL('../src/worker.ts', import.meta.url).pathname], bundle: true, write: false, metafile: true,
    platform: 'neutral', format: 'esm', target: 'es2022', conditions: ['workerd', 'worker', 'browser'], mainFields: ['module', 'main'], logLevel: 'silent',
    // A Node module left unresolved would fail the build below, which is what this test is for.
  }).catch((e: { errors?: { text: string }[] }) => { throw new Error(`The Worker bundle needs something Node-only: ${(e.errors ?? []).map((x) => x.text).slice(0, 5).join('; ')}`) })
  const inputs = Object.keys(result.metafile.inputs)
  for (const banned of ['better-sqlite3', '/node_modules/postgres/', 'nodemailer', 'kysely-postgres-js', '/src/boot.ts', '/src/email/smtp.ts', '/src/db/open.ts', '/src/server.ts']) {
    expect(inputs.filter((i) => i.includes(banned)), banned).toEqual([])
  }
  const imports = Object.values(result.metafile.inputs).flatMap((i) => i.imports.map((x) => x.path))
  expect(imports.filter((p) => p.startsWith('node:') || p === 'fs' || p === 'crypto' || p === 'net')).toEqual([])
})
