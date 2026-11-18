import { expect, test } from 'vitest'
import { createApp } from '../src/app'
import type { Deps } from '../src/pipeline'
import { encryptSecret } from '../src/vault'
import { fixture, makeDeps, model, seed } from './helpers'

const HAIKU = 'openrouter/anthropic/claude-haiku-5.5'
const CLAUDE = 'anthropic/claude-haiku-5-5'

/** Adds an Anthropic key and one Anthropic model that tier `cheapest` ranks first. */
async function addAnthropic(deps: Deps) {
  await deps.db.insertInto('provider_keys').values({ id: 'k-ant', provider: 'anthropic', label: 'ant', ...(await encryptSecret(deps.masterKey, 'sk-ant-test-0000')), status: 'active', drain_until: null, created_at: deps.now() }).execute()
  await deps.db.insertInto('catalog_models').values(model(CLAUDE, { provider: 'anthropic', provider_model_id: 'claude-haiku-5-5', input_price: 0.1, output_price: 0.1 })).execute()
}

const chat = (deps: Deps, token: string, requestId: string, body: Record<string, unknown>) =>
  createApp(deps).request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-gw-namespace': 'billing.invoice-summary', 'x-gw-tier': 'cheapest', 'x-gw-request-id': requestId },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], ...body }),
  })
const lastLog = async (deps: Deps) => (await deps.db.selectFrom('call_logs').selectAll().orderBy('time', 'desc').execute())[0]!

test('a model that cannot serve the request is skipped and the next model answers', async () => {
  const urls: string[] = []
  const { deps } = await makeDeps((async (url: string) => { urls.push(url); return new Response(fixture('openrouter-chat.json'), { status: 200 }) }) as unknown as typeof fetch)
  const { token } = await seed(deps)
  await addAnthropic(deps)
  const res = await chat(deps, token, 'u1', { tools: [{ type: 'function', function: { name: 'f', parameters: {} } }] })
  expect(res.status).toBe(200)
  expect(res.headers.get('x-gw-model')).toBe(HAIKU)
  // The Anthropic adapter refused before any network call. Only OpenRouter was called.
  expect(urls).toEqual(['https://openrouter.ai/api/v1/chat/completions'])
  const row = await lastLog(deps)
  expect(row).toMatchObject({ status: 'ok', model: HAIKU, provider: 'openrouter', attempt_count: 2 })
  const attempts = JSON.parse(row.attempts)
  expect(attempts[0]).toMatchObject({ model: CLAUDE, provider: 'anthropic', status: 400 })
  expect(attempts[0].error).toContain('tools')
  expect(attempts[0].mayHaveBilled).toBeUndefined()
  expect(attempts[1]).toEqual({ model: HAIKU, provider: 'openrouter', status: 200 })
})

test('when no routed model can serve the request, the caller is told so and the request_id is free', async () => {
  let calls = 0
  const { deps } = await makeDeps((async () => { calls++; return new Response(fixture('openrouter-chat.json'), { status: 200 }) }) as unknown as typeof fetch)
  const { token } = await seed(deps)
  await addAnthropic(deps)
  // Leave only the Anthropic model.
  await deps.db.deleteFrom('catalog_models').where('provider', '=', 'openrouter').execute()
  const res = await chat(deps, token, 'u2', { response_format: { type: 'json_object' } })
  expect(res.status).toBe(502)
  expect(await res.json()).toEqual({ error: {
    code: 'provider_error',
    message: 'No model in this tier supports this request.',
    fix: 'Use another tier, or name a model that supports it. GET /v1/models lists the models this token may use.',
  } })
  expect(calls).toBe(0)
  expect(await lastLog(deps)).toMatchObject({ status: 'failed', error_code: 'provider_error', attempt_count: 1 })
  // Nothing was sent, so the same id works again: a plain request is answered by the same model.
  const again = await chat(deps, token, 'u2', {})
  expect((await again.json() as any).error?.code).not.toBe('request_id_reused')
})

test('a refusal from a real provider (HTTP 400) still stops the fallback', async () => {
  const urls: string[] = []
  const { deps } = await makeDeps((async (url: string) => {
    urls.push(url)
    return url.includes('anthropic.com') ? new Response('{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}', { status: 400 }) : new Response(fixture('openrouter-chat.json'), { status: 200 })
  }) as unknown as typeof fetch)
  const { token } = await seed(deps)
  await addAnthropic(deps)
  const res = await chat(deps, token, 'u3', {})
  expect(res.status).toBe(502)
  expect((await res.json() as any).error.message).toBe('The provider returned HTTP 400.')
  expect(urls).toEqual(['https://api.anthropic.com/v1/messages'])
})
