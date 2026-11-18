import { expect, test } from 'vitest'
import { createApp } from '../src/app'
import { fixture, makeDeps, seed } from './helpers'

const okFetch = (async () => new Response(fixture('openrouter-chat.json'), { status: 200 })) as unknown as typeof fetch
const streamFetch = (async () => new Response(fixture('openrouter-stream.txt'), { status: 200 })) as unknown as typeof fetch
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
})

test('streaming: bytes pass through and one log row is written after the stream ends', async () => {
  const { deps, settle } = await makeDeps(streamFetch)
  const { token } = await seed(deps)
  const res = await post(createApp(deps), '/v1/chat/completions', token, { model: 'x', stream: true, messages: [{ role: 'user', content: 'hi' }] }, gw)
  expect(res.headers.get('content-type')).toBe('text/event-stream')
  expect(await deps.db.selectFrom('call_logs').selectAll().execute()).toEqual([])
  expect(await res.text()).toBe(fixture('openrouter-stream.txt'))
  await settle()
  const rows = await deps.db.selectFrom('call_logs').selectAll().execute()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'ok', input_tokens: 120, output_tokens: 30, cost_usd: 0.00021, cost_source: 'provider_reported' })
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
  const { deps, settle } = await makeDeps(streamFetch)
  const { token } = await seed(deps)
  const res = await post(createApp(deps), '/v1/chat/completions', token, { model: 'x', stream: true, messages: [{ role: 'user', content: 'hi' }] }, gw)
  await res.body!.cancel()
  await settle()
  expect(await deps.db.selectFrom('call_logs').select('status').execute()).toEqual([{ status: 'aborted' }])
})
