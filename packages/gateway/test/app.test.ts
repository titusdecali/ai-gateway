import { afterEach, expect, test, vi } from 'vitest'
import { Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler } from 'kysely'
import { createApp, HEALTH_TIMEOUT_MS } from '../src/app'
import type { DB } from '../src/db/types'
import { fixture, makeDeps, seed } from './helpers'

// Every test that spies on console.error is restored here, even when it fails.
afterEach(() => { vi.restoreAllMocks() })

const okFetch = (async () => new Response(fixture('openrouter-chat.json'), { status: 200 })) as unknown as typeof fetch
const streamFetch = (async () => new Response(fixture('openrouter-stream.txt'), { status: 200 })) as unknown as typeof fetch
// Delivers the stream fixture one SSE event per chunk, so a test can read part of the body.
const chunkedStreamFetch = (async () => {
  const parts = fixture('openrouter-stream.txt').split(/(?<=\n\n)/).filter((p) => p.length > 0)
  const enc = new TextEncoder()
  let i = 0
  return new Response(new ReadableStream<Uint8Array>({
    pull(ctrl) { if (i < parts.length) ctrl.enqueue(enc.encode(parts[i++])); else ctrl.close() },
  }), { status: 200 })
}) as unknown as typeof fetch
const post = (app: ReturnType<typeof createApp>, path: string, token: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
const native = { envelope_version: '1', namespace: 'billing.invoice-summary', tier: 'fast-cheap', request_id: 'r1', input: { messages: [{ role: 'user', content: 'hi' }] } }
const gw = { 'x-gw-namespace': 'billing.invoice-summary', 'x-gw-tier': 'fast-cheap', 'x-gw-request-id': 'r2' }

test('GET /healthz', async () => {
  const { deps } = await makeDeps()
  const res = await createApp(deps).request('/healthz')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true })
})

/** A database whose connection is never usable. `acquire` decides how it fails. */
const brokenDb = (acquire: () => Promise<never>) => new Kysely<DB>({ dialect: {
  createAdapter: () => new SqliteAdapter(), createQueryCompiler: () => new SqliteQueryCompiler(),
  createIntrospector: (db) => new SqliteIntrospector(db),
  createDriver: () => ({ init: async () => {}, acquireConnection: acquire, beginTransaction: async () => {}, commitTransaction: async () => {}, rollbackTransaction: async () => {}, releaseConnection: async () => {}, destroy: async () => {} }),
} })

test('GET /healthz answers 503 with ok:false when the database does not answer', async () => {
  const { deps } = await makeDeps()
  deps.db = brokenDb(async () => { throw new Error('connection refused') })
  const res = await createApp(deps).request('/healthz')
  expect(res.status).toBe(503)
  expect(await res.json()).toEqual({ ok: false })
})

test('GET /healthz answers 503 when the database is too slow', async () => {
  const { deps } = await makeDeps()
  deps.db = brokenDb(() => new Promise<never>(() => {}))
  vi.useFakeTimers()
  try {
    const pending = createApp(deps).request('/healthz')
    await vi.advanceTimersByTimeAsync(HEALTH_TIMEOUT_MS + 1)
    const res = await pending
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ ok: false })
  } finally { vi.useRealTimers() }
})

test('POST /v1/run returns the native answer', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const res = await post(createApp(deps), '/v1/run', token, native)
  expect(res.status).toBe(200)
  expect((await res.json() as any).output.text).toBe('The invoice total is $40.')
})

test('POST /v1/chat/completions returns the provider body unchanged', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const res = await post(createApp(deps), '/v1/chat/completions', token, { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, gw)
  expect(res.status).toBe(200)
  expect(res.headers.get('x-gw-model')).toBe('openrouter/anthropic/claude-haiku-5.5')
  expect(await res.json()).toEqual(JSON.parse(fixture('openrouter-chat.json')))
  expect(await deps.db.selectFrom('call_logs').select(['namespace', 'tier', 'request_id']).executeTakeFirst())
    .toEqual({ namespace: 'billing.invoice-summary', tier: 'fast-cheap', request_id: 'r2' })
})

test('a body that is not JSON is envelope_invalid, status 400, with a rejection row', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  for (const path of ['/v1/run', '/v1/chat/completions']) {
    const res = await post(createApp(deps), path, token, '{not json', gw)
    expect(res.status).toBe(400)
    expect((await res.json() as any).error.code).toBe('envelope_invalid')
  }
  expect(await deps.db.selectFrom('call_logs').select('error_code').execute()).toEqual([{ error_code: 'envelope_invalid' }, { error_code: 'envelope_invalid' }])
})

test('missing namespace returns namespace_missing on both endpoints', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const a = await post(createApp(deps), '/v1/run', token, { ...native, namespace: undefined })
  const b = await post(createApp(deps), '/v1/chat/completions', token, { model: 'x', messages: [{ role: 'user', content: 'hi' }] }, { 'x-gw-request-id': 'r3' })
  expect((await a.json() as any).error.code).toBe('namespace_missing')
  expect((await b.json() as any).error.code).toBe('namespace_missing')
  expect(await deps.db.selectFrom('call_logs').select('error_code').execute()).toEqual([{ error_code: 'namespace_missing' }, { error_code: 'namespace_missing' }])
})

test('streaming: bytes pass through and one log row is written after the stream ends', async () => {
  const { deps, settle } = await makeDeps(chunkedStreamFetch)
  const { token } = await seed(deps)
  const res = await post(createApp(deps), '/v1/chat/completions', token, { model: 'x', stream: true, messages: [{ role: 'user', content: 'hi' }] }, gw)
  expect(res.headers.get('content-type')).toBe('text/event-stream')
  const rows = () => deps.db.selectFrom('call_logs').selectAll().execute()
  expect(await rows()).toEqual([])
  const reader = res.body!.getReader()
  const first = await reader.read()
  expect(first.done).toBe(false)
  const dec = new TextDecoder()
  let text = dec.decode(first.value, { stream: true })
  expect(text.length).toBeLessThan(fixture('openrouter-stream.txt').length)
  expect(await rows()).toEqual([])
  for (;;) {
    const r = await reader.read()
    if (r.done) break
    text += dec.decode(r.value, { stream: true })
  }
  expect(text).toBe(fixture('openrouter-stream.txt'))
  await settle()
  const done = await rows()
  expect(done).toHaveLength(1)
  expect(done[0]).toMatchObject({ status: 'ok', input_tokens: 120, output_tokens: 30, cost_usd: 0.00021, cost_source: 'provider_reported' })
})

test('streaming on the native endpoint with input.stream', async () => {
  const { deps, settle } = await makeDeps(streamFetch)
  const { token } = await seed(deps)
  const res = await post(createApp(deps), '/v1/run', token, { ...native, input: { ...native.input, stream: true } })
  expect(await res.text()).toContain('data: [DONE]')
  await settle()
  expect(await deps.db.selectFrom('call_logs').select('status').execute()).toEqual([{ status: 'ok' }])
})

test('a client that disconnects mid-stream still gets one log row, status aborted', async () => {
  const { deps, settle } = await makeDeps(chunkedStreamFetch)
  const { token } = await seed(deps)
  const res = await post(createApp(deps), '/v1/chat/completions', token, { model: 'x', stream: true, messages: [{ role: 'user', content: 'hi' }] }, gw)
  const rows = () => deps.db.selectFrom('call_logs').select('status').execute()
  expect(await rows()).toEqual([])
  const reader = res.body!.getReader()
  expect((await reader.read()).done).toBe(false)
  expect(await rows()).toEqual([])
  await reader.cancel()
  await settle()
  expect(await rows()).toEqual([{ status: 'aborted' }])
})

const bigBody = { ...native, input: { messages: [{ role: 'user', content: 'x'.repeat(500) }] } }

test('a body over the size limit gets 413 envelope_invalid and no log row', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const app = createApp(deps, { maxBodyBytes: 100 })
  for (const path of ['/v1/run', '/v1/chat/completions']) {
    const res = await post(app, path, token, bigBody, gw)
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ error: { code: 'envelope_invalid', message: 'The request body is larger than 10 MB.', fix: 'Send a smaller request. Move large files out of the prompt.' } })
  }
  expect(await deps.db.selectFrom('call_logs').selectAll().execute()).toEqual([])
})

test('an error that escapes the routes becomes a 500 internal_error without the error text', async () => {
  const { deps } = await makeDeps(okFetch)
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const app = createApp(deps)
  app.get('/boom', () => { throw new Error('secret db detail') })
  const res = await app.request('/boom')
  expect(res.status).toBe(500)
  const text = await res.text()
  expect(JSON.parse(text)).toEqual({ error: { code: 'internal_error', message: 'The gateway hit an internal error.', fix: 'Try again. If it keeps failing, tell an admin and give them the request_id.' } })
  expect(text).not.toContain('secret db detail')
  expect(spy).toHaveBeenCalledTimes(1)
})

test('unknown paths and methods get a 404 JSON error', async () => {
  const { deps } = await makeDeps(okFetch)
  const app = createApp(deps)
  for (const path of ['/v1/run', '/nope']) {
    const res = await app.request(path)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'No such endpoint.', fix: 'Use POST /v1/run, POST /v1/chat/completions, GET /v1/models, or GET /v1/tiers.' } })
  }
})

test('a streamed body with no Content-Length over the limit gets 413', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const app = createApp(deps, { maxBodyBytes: 100 })
  const bytes = new TextEncoder().encode(JSON.stringify(bigBody))
  for (const path of ['/v1/run', '/v1/chat/completions']) {
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (let i = 0; i < bytes.length; i += 50) ctrl.enqueue(bytes.slice(i, i + 50))
        ctrl.close()
      },
    })
    const req = new Request(`http://localhost${path}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...gw },
      body, duplex: 'half',
    } as RequestInit & { duplex: 'half' })
    expect(req.headers.get('content-length')).toBeNull()
    const res = await app.fetch(req)
    expect(res.status).toBe(413)
  }
  expect(await deps.db.selectFrom('call_logs').selectAll().execute()).toEqual([])
})
