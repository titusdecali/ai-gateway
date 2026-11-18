import { sql } from 'kysely'
import { afterEach, expect, test, vi } from 'vitest'
import { parseNative } from '../src/envelope'
import { handleCall } from '../src/pipeline'
import { SAFE_STREAM_ERROR } from '../src/providers/sse'
import { createToken } from '../src/tokens'
import { encryptSecret } from '../src/vault'
import { fixture, makeDeps, model, seed } from './helpers'

const okFetch = (async () => new Response(fixture('openrouter-chat.json'), { status: 200 })) as unknown as typeof fetch
const envelope = (over: Record<string, unknown> = {}) => ({
  envelope_version: '1', namespace: 'billing.invoice-summary', tier: 'fast-cheap', request_id: crypto.randomUUID(),
  purpose: 'Summarize one invoice', input: { messages: [{ role: 'user', content: 'hi' }] }, metadata: { customer_id: 'c_1' }, ...over,
})
const run = (deps: Parameters<typeof handleCall>[0], token: string | undefined, body: unknown) =>
  handleCall(deps, token && `Bearer ${token}`, () => parseNative(body), 'native')
// Every test that spies on console.error is restored here, even when it fails.
afterEach(() => { vi.restoreAllMocks() })
const logs = (deps: Parameters<typeof handleCall>[0]) => deps.db.selectFrom('call_logs').selectAll().orderBy('time').execute()

test('a valid call returns the answer and writes one log row', async () => {
  const { deps, advance } = await makeDeps((async (...a: unknown[]) => { advance(250); return (okFetch as any)(...a) }) as unknown as typeof fetch)
  const { token, tokenId } = await seed(deps)
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(200)
  const body = await res.json() as any
  expect(body).toMatchObject({
    model: 'openrouter/anthropic/claude-haiku-5.5', provider: 'openrouter',
    output: { text: 'The invoice total is $40.', finish_reason: 'stop' },
    usage: { input_tokens: 120, output_tokens: 30, cached_tokens: 20, cost_usd: 0.00021, cost_source: 'provider_reported' },
  })
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    status: 'ok', latency_ms: 250, namespace: 'billing.invoice-summary', tier: 'fast-cheap', purpose: 'Summarize one invoice',
    actor_type: 'human', actor_id: 'u1', owner_id: null, token_id: tokenId,
    provider: 'openrouter', provider_key_label: 'main', model: 'openrouter/anthropic/claude-haiku-5.5',
    input_tokens: 120, output_tokens: 30, cached_tokens: 20, cost_usd: 0.00021, cost_source: 'provider_reported', error_code: null,
  })
  expect(JSON.parse(rows[0]!.metadata!)).toEqual({ customer_id: 'c_1' })
  expect(JSON.parse(rows[0]!.attempts)).toEqual([{ model: 'openrouter/anthropic/claude-haiku-5.5', provider: 'openrouter', status: 200 }])
  expect(JSON.stringify(rows[0])).not.toContain('sk-or-test')
  expect(JSON.stringify(rows[0])).not.toContain(token)
})

test('an agent token call records the owner', async () => {
  const { deps } = await makeDeps(okFetch)
  await seed(deps)
  const { token } = await createToken(deps.db, { label: 'ci', actorType: 'agent', actorId: 'ci-bot', ownerId: 'u1', allowedNamespaces: ['*'] }, deps.now())
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(200)
  expect((await logs(deps))[0]).toMatchObject({ status: 'ok', actor_type: 'agent', actor_id: 'ci-bot', owner_id: 'u1' })
})

test('a pinned model is used', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const res = await run(deps, token, envelope({ tier: null, model: 'openrouter/anthropic/claude-opus-5.5' }))
  expect((await res.json() as any).model).toBe('openrouter/anthropic/claude-opus-5.5')
})

test('no usage in the answer: zero tokens, zero cost, computed', async () => {
  const noUsage = JSON.stringify({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }] })
  const { deps } = await makeDeps((async () => new Response(noUsage, { status: 200 })) as unknown as typeof fetch)
  const { token } = await seed(deps)
  expect((await run(deps, token, envelope())).status).toBe(200)
  expect((await logs(deps))[0]).toMatchObject({ status: 'ok', input_tokens: 0, output_tokens: 0, cost_usd: 0, cost_source: 'computed' })
})

test('provider failure: caller gets provider_error without the provider text; the log keeps it', async () => {
  const { deps } = await makeDeps((async () => new Response('authorization: Bearer sk-or-test-key-1234 rejected', { status: 500 })) as unknown as typeof fetch)
  const { token } = await seed(deps)
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(502)
  const text = await res.text()
  expect(JSON.parse(text).error.code).toBe('provider_error')
  expect(text).not.toContain('sk-or-test')
  const row = (await logs(deps))[0]!
  expect(row).toMatchObject({ status: 'failed', error_code: 'provider_error', model: 'openrouter/anthropic/claude-haiku-5.5' })
  expect(JSON.parse(row.attempts)[0]).toMatchObject({ status: 500 })
  expect(row.attempts).not.toContain('sk-or-test-key-1234')
})

// One row per rejection code this plan can produce. budget_exceeded comes in Plan 3, rule_blocked in Plan 4.
test.each([
  ['token_invalid', 401, () => ({ tokenOverride: 'gw_' + 'x'.repeat(43) })],
  ['envelope_invalid', 400, () => ({ body: envelope({ envelope_version: '9' }) })],
  ['namespace_missing', 400, () => ({ body: envelope({ namespace: undefined }) })],
  ['namespace_not_registered', 400, () => ({ body: envelope({ namespace: 'billing.unknown' }) })],
  ['tier_and_model_both_set', 400, () => ({ body: envelope({ model: 'openrouter/anthropic/claude-opus-5.5' }) })],
  ['tier_unknown', 400, () => ({ body: envelope({ tier: 'turbo' }) })],
  ['model_not_allowed', 403, () => ({ body: envelope({ tier: null, model: 'openrouter/not/in-catalog' }) })],
  ['no_model_available', 503, () => ({ body: envelope({ tier: 'free' }) })],
] as const)('%s returns %i and writes a rejection row', async (code, status, make) => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const m = make() as { body?: unknown; tokenOverride?: string }
  const res = await run(deps, m.tokenOverride ?? token, m.body ?? envelope())
  expect(res.status).toBe(status)
  const body = await res.json() as any
  expect(body.error.code).toBe(code)
  expect(body.error.fix.length).toBeGreaterThan(0)
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'rejected', error_code: code, cost_usd: 0 })
  expect(rows[0]!.actor_id).toBe(code === 'token_invalid' ? null : 'u1')
})

test('namespace_not_registered fix names the namespace and the admin page', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const body = await (await run(deps, token, envelope({ namespace: 'billing.unknown' }))).json() as any
  expect(body.error.fix).toContain("'billing.unknown'")
  expect(body.error.fix).toContain('/admin/namespaces')
})

test('token_expired', async () => {
  const { deps, advance } = await makeDeps(okFetch)
  await seed(deps)
  const { token } = await createToken(deps.db, { label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'], expiresAt: deps.now() + 1000 }, deps.now())
  advance(2000)
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(401)
  expect((await res.json() as any).error.code).toBe('token_expired')
  expect((await logs(deps))[0]).toMatchObject({ status: 'rejected', error_code: 'token_expired', actor_id: 'u1' })
})

test('token_scope_denied for a namespace, a tier, and model_not_allowed for a model outside the token', async () => {
  const { deps } = await makeDeps(okFetch)
  await seed(deps)
  await deps.db.insertInto('namespaces').values({ name: 'support.chat', created_at: 0, log_text: 0, text_retention_days: null }).execute()
  const { token } = await createToken(deps.db, {
    label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['billing.*'],
    allowedTiers: ['fast-cheap'], allowedModels: ['openrouter/anthropic/claude-haiku-5.5'],
  }, deps.now())
  const codeFor = async (over: Record<string, unknown>) => (await (await run(deps, token, envelope(over))).json() as any).error?.code
  expect(await codeFor({ namespace: 'support.chat' })).toBe('token_scope_denied')
  expect(await codeFor({ tier: 'smartest' })).toBe('token_scope_denied')
  expect(await codeFor({ tier: null, model: 'openrouter/anthropic/claude-opus-5.5' })).toBe('model_not_allowed')
  expect(await codeFor({})).toBeUndefined()
})

test('a tier only picks from models the token may use', async () => {
  const { deps } = await makeDeps(okFetch)
  await seed(deps)
  const { token } = await createToken(deps.db, { label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'], allowedModels: ['openrouter/anthropic/claude-haiku-5.5'] }, deps.now())
  const body = await (await run(deps, token, envelope({ tier: 'smartest' }))).json() as any
  expect(body.model).toBe('openrouter/anthropic/claude-haiku-5.5')
})

test('pending and retired models, and models with no provider key, are never used', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  await deps.db.insertInto('catalog_models').values([
    model('openrouter/x/pending', { status: 'pending', quality: 100 }),
    model('openrouter/x/retired', { status: 'retired', quality: 100 }),
    model('openai/gpt-top', { provider: 'openai', provider_model_id: 'gpt-top', quality: 100 }),
  ]).execute()
  const body = await (await run(deps, token, envelope({ tier: 'smartest' }))).json() as any
  expect(body.model).toBe('openrouter/anthropic/claude-opus-5.5')
})

test('request_id_reused inside 24 hours for the same token; allowed after; allowed for another token', async () => {
  const { deps, advance } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const e = envelope({ request_id: 'same-id' })
  expect((await run(deps, token, e)).status).toBe(200)
  const again = await run(deps, token, e)
  expect(again.status).toBe(409)
  expect((await again.json() as any).error.code).toBe('request_id_reused')
  const other = await createToken(deps.db, { label: 'o', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'] }, deps.now())
  expect((await run(deps, other.token, e)).status).toBe(200)
  advance(24 * 60 * 60 * 1000 + 1)
  expect((await run(deps, token, e)).status).toBe(200)
})

test('a draining key is used only when no active key exists; a retired key never', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  await deps.db.updateTable('provider_keys').set({ status: 'draining' }).where('id', '=', 'k1').execute()
  await run(deps, token, envelope())
  expect((await logs(deps))[0]).toMatchObject({ status: 'ok', provider_key_label: 'main' })
  await deps.db.updateTable('provider_keys').set({ status: 'retired' }).where('id', '=', 'k1').execute()
  const res = await run(deps, token, envelope())
  expect((await res.json() as any).error.code).toBe('no_model_available')
})

test('a call rejected with no_model_available does not use up its request_id', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const e = envelope({ tier: 'free', request_id: 'free-id' })
  expect((await run(deps, token, e)).status).toBe(503)
  await deps.db.insertInto('catalog_models').values(model('openrouter/x/free', { is_free: 1, input_price: 0, output_price: 0, cached_input_price: 0 })).execute()
  expect((await run(deps, token, e)).status).toBe(200)
})

test('a call rejected with namespace_not_registered does not use up its request_id', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const e = envelope({ namespace: 'billing.later', request_id: 'ns-id' })
  expect((await run(deps, token, e)).status).toBe(400)
  await deps.db.insertInto('namespaces').values({ name: 'billing.later', created_at: 0, log_text: 0, text_retention_days: null }).execute()
  expect((await run(deps, token, e)).status).toBe(200)
})

test('an unexpected error returns a plain 500 and writes one failed row', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  deps.masterKey = { ...deps.masterKey, unwrap: async () => { throw new Error('secret-detail-xyz') } }
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(500)
  const text = await res.text()
  expect(JSON.parse(text).error).toEqual({
    code: 'internal_error', message: 'The gateway hit an internal error.',
    fix: 'Try again. If it keeps failing, tell an admin and give them the request_id.',
  })
  expect(text).not.toContain('secret-detail-xyz')
  expect(spy).toHaveBeenCalledTimes(1)
  // Only the error name and message are printed, never the error object.
  expect(spy.mock.calls[0]!.every((a) => typeof a === 'string')).toBe(true)
  expect(spy.mock.calls[0]!.join(' ')).toContain('secret-detail-xyz')
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'failed', error_code: 'internal_error', actor_id: 'u1' })
})

test('a token limited by tier may not pin a model unless the model is listed', async () => {
  const { deps } = await makeDeps(okFetch)
  await seed(deps)
  const bare = await createToken(deps.db, { label: 'a', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'], allowedTiers: ['fast-cheap'] }, deps.now())
  const res = await run(deps, bare.token, envelope({ tier: null, model: 'openrouter/anthropic/claude-opus-5.5' }))
  expect(res.status).toBe(403)
  expect((await res.json() as any).error.code).toBe('token_scope_denied')
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'rejected', error_code: 'token_scope_denied' })
  const listed = await createToken(deps.db, { label: 'b', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'], allowedTiers: ['fast-cheap'], allowedModels: ['openrouter/anthropic/claude-haiku-5.5'] }, deps.now())
  const ok = await run(deps, listed.token, envelope({ tier: null, model: 'openrouter/anthropic/claude-haiku-5.5' }))
  expect(ok.status).toBe(200)
})

const streamFetch = (async () => new Response(fixture('openrouter-stream.txt'), { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch
const streamEnvelope = () => envelope({ input: { messages: [{ role: 'user', content: 'hi' }], stream: true } })

test('a streamed call writes its row only after the body is read', async () => {
  const { deps, settle } = await makeDeps(streamFetch)
  const { token } = await seed(deps)
  const res = await run(deps, token, streamEnvelope())
  expect(res.status).toBe(200)
  expect(await logs(deps)).toHaveLength(0)
  await res.text()
  await settle()
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'ok', input_tokens: 120, output_tokens: 30, cost_usd: 0.00021, cost_source: 'provider_reported' })
})

test('a cancelled stream writes one aborted row', async () => {
  const { deps, settle } = await makeDeps(streamFetch)
  const { token } = await seed(deps)
  const res = await run(deps, token, streamEnvelope())
  await res.body!.cancel()
  await settle()
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'aborted' })
})

test('a provider failure releases the request_id; a success still blocks reuse', async () => {
  let fail = true
  const { deps } = await makeDeps((async () => fail ? new Response('down', { status: 500 }) : new Response(fixture('openrouter-chat.json'), { status: 200 })) as unknown as typeof fetch)
  const { token } = await seed(deps)
  const e = envelope({ request_id: 'retry-id' })
  expect((await run(deps, token, e)).status).toBe(502)
  fail = false
  expect((await run(deps, token, e)).status).toBe(200)
  expect((await run(deps, token, e)).status).toBe(409)
})

const dropLogs = (deps: Parameters<typeof handleCall>[0]) => sql`drop table call_logs`.execute(deps.db)
const allStrings = (calls: unknown[][]) => calls.every((c) => c.every((a) => typeof a === 'string'))

test('log write fails after a successful non-stream call: caller still gets the answer, one console.error, no row', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { deps } = await makeDeps((async () => { await dropLogs(deps); return new Response(fixture('openrouter-chat.json'), { status: 200 }) }) as unknown as typeof fetch)
  const { token } = await seed(deps)
  const res = await run(deps, token, envelope())
  expect(res.status).toBe(200)
  expect((await res.json() as any).output.text).toBe('The invoice total is $40.')
  expect(spy).toHaveBeenCalledTimes(1)
  expect(allStrings(spy.mock.calls)).toBe(true)
  await expect(logs(deps)).rejects.toThrow()
})

test('log write fails after a stream call: body is delivered in full, one console.error, no unhandled rejection', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  try {
    const { deps, settle } = await makeDeps(streamFetch)
    const { token } = await seed(deps)
    const res = await run(deps, token, streamEnvelope())
    await dropLogs(deps)
    expect(await res.text()).toBe(fixture('openrouter-stream.txt'))
    await settle()
    await new Promise((r) => setTimeout(r, 10))
    expect(spy).toHaveBeenCalledTimes(1)
    expect(allStrings(spy.mock.calls)).toBe(true)
    expect(unhandled).not.toHaveBeenCalled()
  } finally {
    process.off('unhandledRejection', unhandled)
  }
})

test('log write fails on a rejection: the JSON error is still returned', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  await dropLogs(deps)
  const res = await run(deps, token, envelope({ tier: 'turbo' }))
  expect(res.status).toBe(400)
  expect((await res.json() as any).error.code).toBe('tier_unknown')
  expect(spy).toHaveBeenCalledTimes(1)
  expect(allStrings(spy.mock.calls)).toBe(true)
})

test('a provider timeout (status 0) keeps the request_id reserved; a retry gets 409', async () => {
  let n = 0
  const { deps } = await makeDeps((async () => { n++; throw new Error('connection dropped') }) as unknown as typeof fetch)
  const { token } = await seed(deps)
  const e = envelope({ request_id: 'timeout-id' })
  expect((await run(deps, token, e)).status).toBe(502)
  const again = await run(deps, token, e)
  expect(again.status).toBe(409)
  expect((await again.json() as any).error.code).toBe('request_id_reused')
  expect(n).toBe(1)
})

test('a catalog row whose provider is "constructor" never matches a prototype key', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const enc = await encryptSecret(deps.masterKey, 'sk-x')
  await deps.db.insertInto('provider_keys').values({ id: 'k2', provider: 'constructor', label: 'odd', ...enc, status: 'active', drain_until: null, created_at: 0 }).execute()
  await deps.db.insertInto('catalog_models').values(model('constructor/top', { provider: 'constructor', provider_model_id: 'top', quality: 100 })).execute()
  const body = await (await run(deps, token, envelope({ tier: 'smartest' }))).json() as any
  expect(body.model).toBe('openrouter/anthropic/claude-opus-5.5')
  const pinned = await run(deps, token, envelope({ tier: null, model: 'constructor/top' }))
  expect(pinned.status).toBe(403)
  expect((await pinned.json() as any).error.code).toBe('model_not_allowed')
})

test('computed cost through the pipeline: cached tokens use the cached price', async () => {
  const answer = JSON.stringify({
    choices: [{ message: { content: 'x' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000, prompt_tokens_details: { cached_tokens: 200_000 } },
  })
  const { deps } = await makeDeps((async () => new Response(answer, { status: 200 })) as unknown as typeof fetch)
  const { token } = await seed(deps)
  expect((await run(deps, token, envelope())).status).toBe(200)
  const row = (await logs(deps))[0]!
  // Haiku prices: input $1, cached input $0.10, output $5 per million tokens.
  // (1,000,000 - 200,000) * 1 + 200,000 * 0.10 + 100,000 * 5, per million = 0.8 + 0.02 + 0.5 = 1.32
  expect(row.cost_usd).toBeCloseTo(1.32, 10)
  expect(row).toMatchObject({ cost_source: 'computed', input_tokens: 1_000_000, output_tokens: 100_000, cached_tokens: 200_000 })
})

test('two calls started together with the same request_id: one succeeds, one gets 409', async () => {
  const { deps } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const e = envelope({ request_id: 'race-id' })
  const results = await Promise.all([run(deps, token, e), run(deps, token, e)])
  expect(results.map((r) => r.status).sort()).toEqual([200, 409])
})

test('request_id reuse at 24 hours minus 1 ms is refused; at 24 hours plus 1 ms it is allowed', async () => {
  const day = 24 * 60 * 60 * 1000
  const { deps, advance } = await makeDeps(okFetch)
  const { token } = await seed(deps)
  const e = envelope({ request_id: 'edge-id' })
  expect((await run(deps, token, e)).status).toBe(200)
  advance(day - 1)
  expect((await run(deps, token, e)).status).toBe(409)
  advance(2)
  expect((await run(deps, token, e)).status).toBe(200)
})

test('provider answered 200 with an unusable body: request_id stays reserved, retry gets 409, provider called once', async () => {
  let calls = 0
  const { deps } = await makeDeps((async () => { calls++; return new Response('not json', { status: 200 }) }) as unknown as typeof fetch)
  const { token } = await seed(deps)
  const e = envelope({ request_id: 'unusable-id' })
  const first = await run(deps, token, e)
  expect(first.status).toBe(502)
  const body = await first.json() as any
  expect(body.error.code).toBe('provider_error')
  expect(body.error.message).toBe('The provider answered, but the answer could not be used.')
  expect(body.error.fix).toBe('Send a new request_id to try again. A provider may have charged for this attempt.')
  expect((await run(deps, token, e)).status).toBe(409)
  expect(calls).toBe(1)
})

test('provider 200 with an error object: request_id is released, retry is allowed, provider called twice', async () => {
  let calls = 0
  const { deps } = await makeDeps((async () => { calls++; return new Response('{"error":{"code":429,"message":"slow down"}}', { status: 200 }) }) as unknown as typeof fetch)
  const { token } = await seed(deps)
  const e = envelope({ request_id: 'errobj-id' })
  expect((await run(deps, token, e)).status).toBe(502)
  expect((await run(deps, token, e)).status).toBe(502)
  expect(calls).toBe(2)
})

// ---- Plan 2 Task 5: fallback to the next model ----

type Answer = () => Response | Promise<Response>
const okJson = () => new Response(fixture('openrouter-chat.json'), { status: 200 })
const okStream = () => new Response(fixture('openrouter-stream.txt'), { status: 200, headers: { 'content-type': 'text/event-stream' } })
const timeout = () => { throw new DOMException('timed out', 'TimeoutError') }

/** A fake fetch that answers by the `model` field of the request body and records every call. */
function routedFetch(answers: Record<string, Answer>) {
  const calls: { model: string; url: string; authorization: string | null }[] = []
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body)) as { model: string }
    const headers = new Headers(init!.headers)
    calls.push({ model: body.model, url: String(url), authorization: headers.get('authorization') })
    const answer = answers[body.model]
    if (!answer) throw new Error(`no fake answer for ${body.model}`)
    return answer()
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

/** Three active models in tier smartest, ranked top, mid, low. The two seeded models are removed. */
async function seedThree(deps: Parameters<typeof handleCall>[0]) {
  const seeded = await seed(deps)
  await deps.db.deleteFrom('catalog_models').execute()
  await deps.db.insertInto('catalog_models').values([
    model('openrouter/x/top', { quality: 99 }),
    model('openrouter/x/mid', { quality: 90 }),
    model('openrouter/x/low', { quality: 80 }),
  ]).execute()
  return seeded
}
const smart = (over: Record<string, unknown> = {}) => envelope({ tier: 'smartest', ...over })
const boom = () => new Response('boom', { status: 500 })
const attemptsOf = (row: { attempts: string }) => JSON.parse(row.attempts) as { model: string; provider: string; status: number; error?: string }[]
const T = (m: string) => ({ model: `openrouter/x/${m}`, provider: 'openrouter' })

test('fallback on 500: the second model answers; both attempts are logged', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': boom, 'x/mid': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, smart())
  expect(res.status).toBe(200)
  expect((await res.json() as any).model).toBe('openrouter/x/mid')
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'ok', model: 'openrouter/x/mid', attempt_count: 2 })
  expect(attemptsOf(rows[0]!)).toEqual([{ ...T('top'), status: 500, error: 'boom' }, { ...T('mid'), status: 200 }])
})

test('fallback on 429: the second model answers', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': () => new Response('slow down', { status: 429 }), 'x/mid': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, smart())
  expect(res.status).toBe(200)
  expect((await res.json() as any).model).toBe('openrouter/x/mid')
  const rows = await logs(deps)
  expect(rows[0]).toMatchObject({ status: 'ok', model: 'openrouter/x/mid', attempt_count: 2 })
  expect(attemptsOf(rows[0]!)).toEqual([{ ...T('top'), status: 429, error: 'slow down' }, { ...T('mid'), status: 200 }])
})

test('fallback on a timeout: the first attempt is logged with status 0', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': timeout, 'x/mid': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, smart())
  expect(res.status).toBe(200)
  const rows = await logs(deps)
  expect(rows[0]).toMatchObject({ status: 'ok', model: 'openrouter/x/mid', attempt_count: 2 })
  expect(attemptsOf(rows[0]!)[0]).toMatchObject({ ...T('top'), status: 0 })
})

test('Review Focus 5: 500, then timeout, then success; the id stays reserved', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': boom, 'x/mid': timeout, 'x/low': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const e = smart({ request_id: 'rf5-id' })
  const res = await run(deps, token, e)
  expect(res.status).toBe(200)
  expect((await res.json() as any).model).toBe('openrouter/x/low')
  expect((await logs(deps))[0]).toMatchObject({ status: 'ok', model: 'openrouter/x/low', attempt_count: 3 })
  const again = await run(deps, token, e)
  expect((await again.json() as any).error.code).toBe('request_id_reused')
})

test('at most 2 fallbacks: three models are tried, not five', async () => {
  const { fetchImpl, calls } = routedFetch({ 'x/top': boom, 'x/mid': boom, 'x/low': boom })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  await deps.db.insertInto('catalog_models').values([model('openrouter/x/four', { quality: 75 }), model('openrouter/x/five', { quality: 74 })]).execute()
  const res = await run(deps, token, smart())
  expect(res.status).toBe(502)
  expect((await res.json() as any).error.code).toBe('provider_error')
  expect(calls).toHaveLength(3)
  expect((await logs(deps))[0]).toMatchObject({ status: 'failed', error_code: 'provider_error', attempt_count: 3 })
})

test('no fallback on a 400', async () => {
  const { fetchImpl, calls } = routedFetch({ 'x/top': () => new Response('bad request', { status: 400 }), 'x/mid': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, smart())
  expect(res.status).toBe(502)
  const body = await res.json() as any
  expect(body.error.code).toBe('provider_error')
  expect(body.error.message).toBe('The provider returned HTTP 400.')
  expect(calls).toHaveLength(1)
})

test('a model named by the caller has no fallback', async () => {
  const { fetchImpl, calls } = routedFetch({ 'x/top': boom, 'x/mid': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, envelope({ tier: null, model: 'openrouter/x/top' }))
  expect(res.status).toBe(502)
  expect(calls).toHaveLength(1)
})

test('the id is released after clean failures', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': boom, 'x/mid': boom, 'x/low': boom })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const e = smart({ request_id: 'clean-id' })
  expect((await run(deps, token, e)).status).toBe(502)
  const again = await run(deps, token, e)
  expect((await again.json() as any).error.code).toBe('provider_error')
})

test('the id is kept when any attempt timed out; the fix says to send a new request_id', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': timeout, 'x/mid': boom, 'x/low': boom })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const e = smart({ request_id: 'kept-timeout-id' })
  const first = await run(deps, token, e)
  expect(first.status).toBe(502)
  expect((await first.json() as any).error.fix).toContain('Send a new request_id')
  expect((await (await run(deps, token, e)).json() as any).error.code).toBe('request_id_reused')
})

test('the id is kept when an attempt gave an unusable 200', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': () => new Response('not json', { status: 200 }), 'x/mid': boom, 'x/low': boom })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const e = smart({ request_id: 'kept-unusable-id' })
  const first = await run(deps, token, e)
  expect(first.status).toBe(502)
  expect((await first.json() as any).error.fix).toContain('Send a new request_id')
  expect((await (await run(deps, token, e)).json() as any).error.code).toBe('request_id_reused')
})

test('fallback works for a streamed call', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': boom, 'x/mid': okStream })
  const { deps, settle } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, smart({ input: { messages: [{ role: 'user', content: 'hi' }], stream: true } }))
  expect(res.status).toBe(200)
  expect(await res.text()).toContain('The invoice')
  await settle()
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'ok', model: 'openrouter/x/mid', attempt_count: 2 })
})

test('fallback uses the key of the second provider', async () => {
  const { fetchImpl, calls } = routedFetch({ 'x/top': boom, 'gpt-mid': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const enc = await encryptSecret(deps.masterKey, 'sk-openai-test-9999')
  await deps.db.insertInto('provider_keys').values({ id: 'k-oa', provider: 'openai', label: 'oa-main', ...enc, status: 'active', drain_until: null, created_at: 0 }).execute()
  await deps.db.deleteFrom('catalog_models').where('id', 'in', ['openrouter/x/mid', 'openrouter/x/low']).execute()
  await deps.db.insertInto('catalog_models').values(model('openai/gpt-mid', { provider: 'openai', provider_model_id: 'gpt-mid', quality: 90 })).execute()
  const res = await run(deps, token, smart())
  expect(res.status).toBe(200)
  expect(calls).toHaveLength(2)
  expect(calls[0]!.authorization).toBe('Bearer sk-or-test-key-1234')
  expect(calls[1]!.authorization).toBe('Bearer sk-openai-test-9999')
  expect((await logs(deps))[0]).toMatchObject({ status: 'ok', provider: 'openai', provider_key_label: 'oa-main', model: 'openai/gpt-mid', attempt_count: 2 })
})

test('an error inside a stream after a fallback: the caller gets the safe text; the log keeps the scrubbed provider text', async () => {
  const errStream = () => new Response(
    'data: {"choices":[{"index":0,"delta":{"content":"Hello"}}]}\n\ndata: {"error":{"code":502,"message":"upstream detail sk-or-test-key-1234"}}\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } })
  const { fetchImpl } = routedFetch({ 'x/top': boom, 'x/mid': errStream })
  const { deps, settle } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, smart({ input: { messages: [{ role: 'user', content: 'hi' }], stream: true } }))
  const text = await res.text()
  await settle()
  expect(text.endsWith(SAFE_STREAM_ERROR)).toBe(true)
  expect(text).not.toContain('upstream detail')
  const row = (await logs(deps))[0]!
  expect(row).toMatchObject({ status: 'failed', error_code: 'provider_error', attempt_count: 2 })
  expect(attemptsOf(row)).toEqual([{ ...T('top'), status: 500, error: 'boom' }, { ...T('mid'), status: 200, error: 'upstream detail [provider key]' }])
  expect(row.attempts).not.toContain('sk-or-test-key-1234')
})

test('the caller stops reading a stream: one aborted row with no error code', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': okStream })
  const { deps, settle } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, smart({ input: { messages: [{ role: 'user', content: 'hi' }], stream: true } }))
  const reader = res.body!.getReader()
  await reader.read()
  await reader.cancel()
  await settle()
  const rows = await logs(deps)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ status: 'aborted', error_code: null })
})

test('an internal error before the provider call frees the id', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const good = (await deps.db.selectFrom('provider_keys').select('wrapped_key').where('id', '=', 'k1').executeTakeFirstOrThrow()).wrapped_key
  await deps.db.updateTable('provider_keys').set({ wrapped_key: 'AAAA' }).where('id', '=', 'k1').execute()
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const e = smart({ request_id: 'internal-id' })
  const first = await run(deps, token, e)
  expect(first.status).toBe(500)
  expect((await first.json() as any).error.code).toBe('internal_error')
  const row = (await logs(deps))[0]!
  expect(row).toMatchObject({ status: 'failed', error_code: 'internal_error', attempt_count: 3 })
  expect(attemptsOf(row)[0]).toEqual({ ...T('top'), status: 0, error: 'the gateway could not read this provider key' })
  expect(spy).toHaveBeenCalled()
  await deps.db.updateTable('provider_keys').set({ wrapped_key: good }).where('id', '=', 'k1').execute()
  const again = await run(deps, token, e)
  expect(again.status).toBe(200)
})

// ---- Task 5 fix round 1 ----

/** Adds an openai key and moves the named models to provider openai. */
async function moveToOpenai(deps: Parameters<typeof handleCall>[0], ids: Record<string, string>, wrapped?: string) {
  const enc = await encryptSecret(deps.masterKey, 'sk-openai-test-9999')
  await deps.db.insertInto('provider_keys').values({ id: 'k-oa', provider: 'openai', label: 'oa-main', ...enc, ...(wrapped ? { wrapped_key: wrapped } : {}), status: 'active', drain_until: null, created_at: 0 }).execute()
  for (const [id, pid] of Object.entries(ids)) {
    await deps.db.updateTable('catalog_models').set({ provider: 'openai', provider_model_id: pid }).where('id', '=', id).execute()
  }
}

test('a broken key on the second candidate is skipped; the third answers', async () => {
  const { fetchImpl, calls } = routedFetch({ 'x/top': boom, 'gpt-mid': okJson, 'x/low': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  await moveToOpenai(deps, { 'openrouter/x/mid': 'gpt-mid' }, 'AAAA')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const res = await run(deps, token, smart())
  expect(res.status).toBe(200)
  expect((await res.json() as any).model).toBe('openrouter/x/low')
  expect(calls.map((c) => c.model)).toEqual(['x/top', 'x/low'])
  const row = (await logs(deps))[0]!
  expect(row.attempt_count).toBe(3)
  expect(attemptsOf(row)).toEqual([
    { ...T('top'), status: 500, error: 'boom' },
    { model: 'openrouter/x/mid', provider: 'openai', status: 0, error: 'the gateway could not read this provider key' },
    { ...T('low'), status: 200 },
  ])
})

test('a 500 then a broken key: the caller gets the 500, and the id is free', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': boom })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  await deps.db.deleteFrom('catalog_models').where('id', '=', 'openrouter/x/low').execute()
  await moveToOpenai(deps, { 'openrouter/x/mid': 'gpt-mid' }, 'AAAA')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const e = smart({ request_id: 'broken-second-id' })
  const res = await run(deps, token, e)
  expect(res.status).toBe(502)
  const body = await res.json() as any
  expect(body.error.code).toBe('provider_error')
  expect(body.error.message).toBe('The provider returned HTTP 500.')
  const again = await run(deps, token, e)
  expect((await again.json() as any).error.code).not.toBe('request_id_reused')
})

test('a plain error thrown by an adapter returns 500 and keeps the id used', async () => {
  const { deps } = await makeDeps()
  const { token } = await seedThree(deps)
  deps.providers = { ...deps.providers, openrouter: { id: 'openrouter', call: async () => { throw new Error('bug') } } }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const e = smart({ request_id: 'adapter-bug-id' })
  const res = await run(deps, token, e)
  expect(res.status).toBe(500)
  expect((await res.json() as any).error.code).toBe('internal_error')
  expect((await (await run(deps, token, e)).json() as any).error.code).toBe('request_id_reused')
})

test('a key cut off at the end of the provider text is removed from the log', async () => {
  const key = 'sk-or-test-key-1234'
  const body = 'a'.repeat(490) + key
  const { fetchImpl } = routedFetch({ 'x/top': () => new Response(body, { status: 400 }) })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  await run(deps, token, smart())
  const error = attemptsOf((await logs(deps))[0]!)[0]!.error!
  expect(error.endsWith('[provider key]')).toBe(true)
  expect(error).not.toContain(key.slice(0, 10))
})

test('a text that ends with only 5 characters of the key is left unchanged', async () => {
  const body = 'a'.repeat(20) + 'sk-or'
  const { fetchImpl } = routedFetch({ 'x/top': () => new Response(body, { status: 400 }) })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  await run(deps, token, smart())
  expect(attemptsOf((await logs(deps))[0]!)[0]!.error).toBe(body)
})

test('an unusable 200 on the first model, then a good answer: the failed attempt is marked as possibly billed', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': () => new Response('not json', { status: 200 }), 'x/mid': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  const res = await run(deps, token, smart())
  expect(res.status).toBe(200)
  expect((await res.json() as any).model).toBe('openrouter/x/mid')
  const attempts = attemptsOf((await logs(deps))[0]!)
  expect(attempts[0]).toMatchObject({ ...T('top'), status: 502, mayHaveBilled: true })
  expect(attempts[1]).toEqual({ ...T('mid'), status: 200 })
})

test('a timed-out attempt is marked as possibly billed; a clean 500 is not', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': timeout, 'x/mid': boom, 'x/low': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  await run(deps, token, smart())
  const attempts = attemptsOf((await logs(deps))[0]!)
  expect(attempts[0]).toMatchObject({ status: 0, mayHaveBilled: true })
  expect(attempts[1]).toEqual({ ...T('mid'), status: 500, error: 'boom' })
})

test('the scrub uses the key of the provider that failed', async () => {
  const { fetchImpl } = routedFetch({ 'x/top': boom, 'gpt-mid': () => new Response('bad key sk-openai-test-9999 here', { status: 500 }), 'x/low': okJson })
  const { deps } = await makeDeps(fetchImpl)
  const { token } = await seedThree(deps)
  await moveToOpenai(deps, { 'openrouter/x/mid': 'gpt-mid' })
  expect((await run(deps, token, smart())).status).toBe(200)
  const row = (await logs(deps))[0]!
  const second = attemptsOf(row)[1]!
  expect(second.error).toContain('[provider key]')
  expect(second.error).not.toContain('sk-openai-test-9999')
  expect(row.attempts).not.toContain('sk-openai-test-9999')
})
