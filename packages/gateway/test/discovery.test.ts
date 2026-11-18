import { expect, test } from 'vitest'
import { createApp } from '../src/app'
import { setTierSetting } from '../src/catalog/admin'
import type { Deps } from '../src/pipeline'
import { createToken } from '../src/tokens'
import { encryptSecret } from '../src/vault'
import { makeDeps, model, seed } from './helpers'

const HAIKU = 'openrouter/anthropic/claude-haiku-5.5'
const OPUS = 'openrouter/anthropic/claude-opus-5.5'

const get = (deps: Deps, path: string, token?: string) =>
  createApp(deps).request(path, { headers: token ? { authorization: `Bearer ${token}` } : {} })
const logCount = async (deps: Deps) => (await deps.db.selectFrom('call_logs').select('id').execute()).length

test('GET /v1/models with no token is refused', async () => {
  const { deps } = await makeDeps()
  await seed(deps)
  const res = await get(deps, '/v1/models')
  expect(res.status).toBe(401)
  expect((await res.json() as any).error.code).toBe('token_invalid')
})

test('GET /v1/models lists the usable models, sorted by id, in the OpenAI list shape', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  const res = await get(deps, '/v1/models', token)
  expect(res.status).toBe(200)
  const body = await res.json() as any
  expect(body.object).toBe('list')
  expect(body.data.map((m: any) => m.id)).toEqual([HAIKU, OPUS])
  expect(body.data[0]).toEqual({
    id: HAIKU, object: 'model', owned_by: 'openrouter', provider: 'openrouter', context_window: 200000,
    input_price: 1, output_price: 5, cached_input_price: 0.1, is_free: false,
    modalities: ['text'],
    quality: 70, quality_source: 'estimated', speed: 80, speed_source: 'estimated',
    can_pin: true,
  })
  expect(JSON.stringify(body)).not.toContain('sk-or-test')
})

test('GET /v1/models leaves out pending models, models with no price, and models of a provider with no key', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  await deps.db.insertInto('catalog_models').values([
    model('openrouter/x/pending', { status: 'pending' }),
    model('openrouter/x/noprice', { price_source: 'none' }),
    model('zenmux/x/nokey', { provider: 'zenmux', provider_model_id: 'x/nokey' }),
  ]).execute()
  const body = await (await get(deps, '/v1/models', token)).json() as any
  expect(body.data.map((m: any) => m.id)).toEqual([HAIKU, OPUS])
})

test('GET /v1/models for a token with a model list shows only that list', async () => {
  const { deps } = await makeDeps()
  await seed(deps)
  const { token } = await createToken(deps.db, { label: 'pin', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'], allowedModels: [OPUS] }, deps.now())
  const body = await (await get(deps, '/v1/models', token)).json() as any
  expect(body.data.map((m: any) => [m.id, m.can_pin])).toEqual([[OPUS, true]])
})

test('GET /v1/models for a token limited to tiers shows only the models those tiers route to, and can_pin is false', async () => {
  const { deps } = await makeDeps()
  await seed(deps)
  // A third model that tier `free` routes to, which this token may not use.
  await deps.db.insertInto('catalog_models').values(model('openrouter/x/free', { is_free: 1, input_price: 0, output_price: 0, speed: 10 })).execute()
  const { token } = await createToken(deps.db, { label: 'tiers', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'], allowedTiers: ['fast-cheap'] }, deps.now())
  const body = await (await get(deps, '/v1/models', token)).json() as any
  // fast-cheap needs speed 70 or more: only the haiku model (speed 80) fits.
  expect(body.data.map((m: any) => [m.id, m.can_pin])).toEqual([[HAIKU, false]])
})

test('the discovery endpoints write no call log row', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  await get(deps, '/v1/models', token)
  await get(deps, '/v1/tiers', token)
  await get(deps, '/v1/models')
  expect(await logCount(deps)).toBe(0)
})

test('GET /v1/tiers lists every tier with its current model and fallbacks', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  const res = await get(deps, '/v1/tiers', token)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({
    namespace: null,
    tiers: [
      { tier: 'free', model: null, fallbacks: [] },
      { tier: 'cheapest', model: HAIKU, fallbacks: [OPUS] },
      { tier: 'fast-cheap', model: HAIKU, fallbacks: [] },
      { tier: 'fast-smart', model: null, fallbacks: [] },
      { tier: 'smartest', model: OPUS, fallbacks: [HAIKU] },
    ],
  })
})

test('GET /v1/tiers?namespace= uses the settings of that namespace', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  await setTierSetting(deps.db, { namespace: 'billing.invoice-summary', tier: 'smartest', pinnedModel: HAIKU, fallbackModels: [] }, deps.now())
  const smartest = async (path: string) => ((await (await get(deps, path, token)).json()) as any).tiers.find((t: any) => t.tier === 'smartest')
  const scoped = await (await get(deps, '/v1/tiers?namespace=billing.invoice-summary', token)).json() as any
  expect(scoped.namespace).toBe('billing.invoice-summary')
  expect(scoped.tiers.find((t: any) => t.tier === 'smartest')).toEqual({ tier: 'smartest', model: HAIKU, fallbacks: [OPUS] })
  expect((await smartest('/v1/tiers')).model).toBe(OPUS)
})

test('GET /v1/tiers refuses a namespace that is not registered', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  const res = await get(deps, '/v1/tiers?namespace=sales.x', token)
  expect(res.status).toBe(400)
  expect((await res.json() as any).error.code).toBe('namespace_not_registered')
})

test('GET /v1/tiers refuses a namespace value that is not a valid name', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  const res = await get(deps, '/v1/tiers?namespace=Bad%20Name', token)
  expect(res.status).toBe(400)
  expect((await res.json() as any).error.code).toBe('envelope_invalid')
})

test('GET /v1/tiers refuses a registered namespace the token may not use', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  await deps.db.insertInto('namespaces').values({ name: 'hr.x', created_at: 1, log_text: 0, text_retention_days: null }).execute()
  const res = await get(deps, '/v1/tiers?namespace=hr.x', token)
  expect(res.status).toBe(403)
  expect((await res.json() as any).error.code).toBe('token_scope_denied')
})

test('GET /v1/tiers shows only the tiers the token may use, in the standard order', async () => {
  const { deps } = await makeDeps()
  await seed(deps)
  const { token } = await createToken(deps.db, { label: 'tiers', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'], allowedTiers: ['cheapest', 'free'] }, deps.now())
  const body = await (await get(deps, '/v1/tiers', token)).json() as any
  expect(body.tiers.map((t: any) => t.tier)).toEqual(['free', 'cheapest'])
})

test('an expired token is refused on both endpoints', async () => {
  const { deps } = await makeDeps()
  await seed(deps)
  const { token } = await createToken(deps.db, { label: 'old', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'], expiresAt: deps.now() - 1 }, deps.now() - 10)
  for (const path of ['/v1/models', '/v1/tiers']) {
    const res = await get(deps, path, token)
    expect(res.status).toBe(401)
    expect((await res.json() as any).error.code).toBe('token_expired')
  }
})

test('POST /v1/models is not an endpoint', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  const res = await createApp(deps).request('/v1/models', { method: 'POST', headers: { authorization: `Bearer ${token}` } })
  expect(res.status).toBe(404)
  expect((await res.json() as any).error.code).toBe('not_found')
})

test('a draining key past its time hides that provider from both endpoints', async () => {
  const { deps } = await makeDeps()
  const { token } = await seed(deps)
  await deps.db.updateTable('provider_keys').set({ status: 'draining', drain_until: deps.now() - 1 }).where('id', '=', 'k1').execute()
  expect(((await (await get(deps, '/v1/models', token)).json()) as any).data).toEqual([])
  // A second provider with its own key is still listed.
  await deps.db.insertInto('provider_keys').values({ id: 'k2', provider: 'zenmux', label: 'z', ...(await encryptSecret(deps.masterKey, 'sk-zen-test-0000')), status: 'active', drain_until: null, created_at: deps.now() }).execute()
  await deps.db.insertInto('catalog_models').values(model('zenmux/x/y', { provider: 'zenmux', provider_model_id: 'x/y' })).execute()
  expect(((await (await get(deps, '/v1/models', token)).json()) as any).data.map((m: any) => m.id)).toEqual(['zenmux/x/y'])
})
