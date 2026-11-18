import { expect, test } from 'vitest'
import type { Db, KeyStatus } from '../src/db/types'
import { PROVIDERS } from '../src/providers'
import { DEFAULT_THRESHOLDS } from '../src/catalog/tiers'
import { GLOBAL_NAMESPACE, readThresholds, routeFor, tierPlan, usableKeys, usableModels } from '../src/routing'
import { setSetting } from '../src/settings'
import type { Tier } from '../src/catalog/tiers'
import { authenticate } from '../src/tokens'
import { makeDeps, model, seed } from './helpers'

const OPUS = 'openrouter/anthropic/claude-opus-5.5'
const HAIKU = 'openrouter/anthropic/claude-haiku-5.5'

async function setup() {
  const h = await makeDeps()
  const seeded = await seed(h.deps)
  const token = await authenticate(h.deps.db, 'Bearer ' + seeded.token, h.deps.now())
  return { ...h, deps: h.deps, db: h.deps.db, token }
}

async function putKey(db: Db, id: string, provider: string, status: KeyStatus, created: number, drainUntil: number | null = null) {
  await db.insertInto('provider_keys').values({ id, provider, label: id, ciphertext: 'c', wrapped_key: 'w', last4: '1234', status, drain_until: drainUntil, created_at: created }).execute()
}

// ---- usableKeys ----

type KeyCase = { name: string; rows: (now: number) => [string, KeyStatus, number, number | null][]; expected: string | null }
const keyCases: KeyCase[] = [
  { name: 'newest active wins', rows: () => [['k1', 'active', 1, null], ['k2', 'active', 2, null]], expected: 'k2' },
  { name: 'same time, id breaks the tie', rows: () => [['ka', 'active', 5, null], ['kb', 'active', 5, null]], expected: 'kb' },
  { name: 'active beats a newer draining key', rows: () => [['k1', 'active', 1, null], ['k2', 'draining', 2, null]], expected: 'k1' },
  { name: 'draining key is used while it drains', rows: (now) => [['k2', 'draining', 2, now + 1000]], expected: 'k2' },
  { name: 'draining key past its time is not used', rows: (now) => [['k2', 'draining', 2, now]], expected: null },
  { name: 'retired key is never used', rows: () => [['k3', 'retired', 3, null]], expected: null },
]
test.each(keyCases)('usableKeys: $name', async ({ rows, expected }) => {
  const { db, deps } = await setup()
  await db.deleteFrom('provider_keys').execute()
  for (const [id, status, created, drain] of rows(deps.now())) await putKey(db, id, 'openrouter', status, created, drain)
  const keys = await usableKeys(db, deps.now())
  expect(keys.get('openrouter')?.id ?? null).toBe(expected)
})

// ---- usableModels ----

test('usableModels: a pending model is left out', async () => {
  const { db, token } = await setup()
  await db.insertInto('catalog_models').values(model('openrouter/x/pending', { status: 'pending' })).execute()
  const keys = await usableKeys(db, 0)
  const ids = (await usableModels(db, PROVIDERS, token, keys)).map((m) => m.id)
  expect(ids).not.toContain('openrouter/x/pending')
  expect(ids).toContain(HAIKU)
})
test('usableModels: a model with price_source none is left out', async () => {
  const { db, token } = await setup()
  await db.insertInto('catalog_models').values(model('openrouter/x/noprice', { price_source: 'none' })).execute()
  const ids = (await usableModels(db, PROVIDERS, token, await usableKeys(db, 0))).map((m) => m.id)
  expect(ids).not.toContain('openrouter/x/noprice')
  expect(ids).toContain(HAIKU)
})
test('usableModels: a model whose provider has no usable key is left out', async () => {
  const { db, token } = await setup()
  await db.insertInto('catalog_models').values(model('openai/x/nokey', { provider: 'openai', provider_model_id: 'x/nokey' })).execute()
  const ids = (await usableModels(db, PROVIDERS, token, await usableKeys(db, 0))).map((m) => m.id)
  expect(ids).not.toContain('openai/x/nokey')
  expect(ids).toContain(HAIKU)
})
test('usableModels: a model whose provider is not in the providers argument is left out', async () => {
  const { db, token } = await setup()
  await putKey(db, 'ko', 'other', 'active', 1)
  await db.insertInto('catalog_models').values(model('other/x/m', { provider: 'other', provider_model_id: 'x/m' })).execute()
  const ids = (await usableModels(db, PROVIDERS, token, await usableKeys(db, 0))).map((m) => m.id)
  expect(ids).not.toContain('other/x/m')
  expect(ids).toContain(HAIKU)
})
test('usableModels: allowedModels limits the result to those models', async () => {
  const { db, token } = await setup()
  const ids = (await usableModels(db, PROVIDERS, { ...token, allowedModels: [OPUS] }, await usableKeys(db, 0))).map((m) => m.id)
  expect(ids).toEqual([OPUS])
})

// ---- tierPlan ----

const X = (s: string) => `openrouter/x/${s}`
async function setupTiers() {
  const s = await setup()
  await s.db.deleteFrom('catalog_models').execute()
  await s.db.insertInto('catalog_models').values([
    model(X('a'), { input_price: 1, output_price: 5, quality: 70, speed: 80 }),
    model(X('b'), { input_price: 2, output_price: 10, quality: 80, speed: 80 }),
    model(X('c'), { input_price: 3, output_price: 15, quality: 90, speed: 80 }),
    model(X('d'), { input_price: 4, output_price: 20, quality: 95, speed: 80 }),
    model(X('f'), { input_price: 0, output_price: 0, is_free: 1, quality: 40, speed: 80 }),
  ]).execute()
  const usable = await usableModels(s.db, PROVIDERS, s.token, await usableKeys(s.db, s.deps.now()))
  return { ...s, usable }
}

const row = (namespace: string, pin: string | null, fallbacks: string | null = null) => ({ namespace, pin, fallbacks })
const planCases: { name: string; rows: ReturnType<typeof row>[]; tier: Tier; namespace: string; expected: string[]; settingsTier?: Tier }[] = [
  { name: 'no settings', rows: [], tier: 'cheapest', namespace: 'billing.x', expected: ['f', 'a', 'b'] },
  { name: 'global pin', rows: [row('*', X('a'))], tier: 'smartest', namespace: 'billing.x', expected: ['a', 'd', 'c'] },
  { name: 'namespace row beats the global row', rows: [row('*', X('a')), row('billing.x', X('b'))], tier: 'smartest', namespace: 'billing.x', expected: ['b', 'd', 'c'] },
  { name: 'the namespace row is not used for another namespace', rows: [row('*', X('a')), row('billing.x', X('b'))], tier: 'smartest', namespace: 'sales.y', expected: ['a', 'd', 'c'] },
  { name: 'fallback list with no pin', rows: [row('*', null, JSON.stringify([X('a')]))], tier: 'smartest', namespace: 'billing.x', expected: ['d', 'a', 'c'] },
  { name: 'pin and fallback list', rows: [row('*', X('b'), JSON.stringify([X('a'), X('c')]))], tier: 'smartest', namespace: 'billing.x', expected: ['b', 'a', 'c'] },
  { name: 'a pinned model that is not usable is skipped', rows: [row('*', 'openrouter/x/gone')], tier: 'smartest', namespace: 'billing.x', expected: ['d', 'c', 'b'] },
  { name: 'a paid pin on free is ignored', rows: [row('*', X('d'), JSON.stringify([X('a')]))], tier: 'free', namespace: 'billing.x', expected: ['f'] },
  { name: 'a pin listed again in fallbacks appears once', rows: [row('*', X('d'), JSON.stringify([X('d'), X('c')]))], tier: 'smartest', namespace: 'billing.x', expected: ['d', 'c', 'b'] },
  { name: 'fallback text that is not JSON is ignored', rows: [row('*', null, '{broken')], tier: 'smartest', namespace: 'billing.x', expected: ['d', 'c', 'b'] },
]
test.each(planCases)('tierPlan: $name', async ({ rows, tier, namespace, expected }) => {
  const { db, usable, deps } = await setupTiers()
  for (const r of rows) {
    await db.insertInto('tier_settings').values({ namespace: r.namespace, tier, pinned_model: r.pin, fallback_models: r.fallbacks, updated_at: deps.now() }).execute()
  }
  const plan = await tierPlan(db, usable, tier, namespace)
  expect(plan.map((m) => m.id)).toEqual(expected.map(X))
})

test('tierPlan: saved thresholds are used', async () => {
  const { db, usable, deps } = await setupTiers()
  await setSetting(db, 'tiers.thresholds', { fastCheapMinSpeed: 90, fastSmartMinSpeed: 60, fastSmartMinQuality: 75 }, deps.now())
  expect(await tierPlan(db, usable, 'fast-cheap', 'billing.x')).toEqual([])
})
test('tierPlan: saved thresholds with a missing field fall back to defaults', async () => {
  const { db, usable } = await setupTiers()
  await db.insertInto('settings').values({ key: 'tiers.thresholds', value: '{"fastCheapMinSpeed":90}', updated_at: 1 }).execute()
  expect((await tierPlan(db, usable, 'fast-cheap', 'billing.x')).map((m) => m.id)).toEqual(['f', 'a', 'b'].map(X))
})
test('readThresholds: returns the defaults when nothing is saved', async () => {
  const { db } = await setup()
  expect(await readThresholds(db)).toEqual({ fastCheapMinSpeed: 70, fastSmartMinSpeed: 60, fastSmartMinQuality: 75 })
})
test('GLOBAL_NAMESPACE is the star row', () => { expect(GLOBAL_NAMESPACE).toBe('*') })

// ---- routeFor ----

test('routeFor: a pinned model that is usable returns only that model', async () => {
  const { db, token } = await setup()
  const keys = await usableKeys(db, 0)
  const got = await routeFor(db, PROVIDERS, token, { tier: null, model: OPUS, namespace: 'billing.invoice-summary' }, keys)
  expect(got.map((m) => m.id)).toEqual([OPUS])
})
test('routeFor: a pinned model that is not usable returns model_not_allowed', async () => {
  const { db, token } = await setup()
  const keys = await usableKeys(db, 0)
  await expect(routeFor(db, PROVIDERS, token, { tier: null, model: 'openrouter/x/nope', namespace: 'billing.invoice-summary' }, keys))
    .rejects.toMatchObject({ code: 'model_not_allowed' })
})

// ---- Fix round 1 ----

test('usableKeys: a draining key with no drain time stays usable until it is retired', async () => {
  const { db, deps } = await setup()
  await db.deleteFrom('provider_keys').execute()
  await putKey(db, 'k2', 'openrouter', 'draining', 2, null)
  expect((await usableKeys(db, deps.now() + 10 * 365 * 24 * 3600 * 1000)).get('openrouter')?.id).toBe('k2')
})
test('usableKeys: with two draining keys, the newer one past its time is skipped and the older one is used', async () => {
  const { db, deps } = await setup()
  await db.deleteFrom('provider_keys').execute()
  await putKey(db, 'k1', 'openrouter', 'draining', 1, deps.now() + 1000)
  await putKey(db, 'k2', 'openrouter', 'draining', 2, deps.now())
  expect((await usableKeys(db, deps.now())).get('openrouter')?.id).toBe('k1')
})
test('routeFor: a token allowedModels list leaves out the admin pin and nothing outside the list appears', async () => {
  const { db, token, deps } = await setupTiers()
  await db.insertInto('tier_settings').values({ namespace: '*', tier: 'smartest', pinned_model: X('d'), fallback_models: null, updated_at: deps.now() }).execute()
  const limited = { ...token, allowedModels: [X('a'), X('b')] }
  const got = await routeFor(db, PROVIDERS, limited, { tier: 'smartest', model: null, namespace: 'billing.invoice-summary' }, await usableKeys(db, deps.now()))
  expect(got.map((m) => m.id)).toEqual([X('b'), X('a')])
})
test('routeFor: on the tier path, a namespace row applies to its own namespace only', async () => {
  const { db, token, deps } = await setupTiers()
  await db.insertInto('namespaces').values({ name: 'sales.report', created_at: deps.now(), log_text: 0, text_retention_days: null }).execute()
  await db.insertInto('tier_settings').values({ namespace: 'billing.invoice-summary', tier: 'smartest', pinned_model: X('a'), fallback_models: null, updated_at: deps.now() }).execute()
  const keys = await usableKeys(db, deps.now())
  const own = await routeFor(db, PROVIDERS, token, { tier: 'smartest', model: null, namespace: 'billing.invoice-summary' }, keys)
  const other = await routeFor(db, PROVIDERS, token, { tier: 'smartest', model: null, namespace: 'sales.report' }, keys)
  expect(own[0]!.id).toBe(X('a'))
  expect(other[0]!.id).toBe(X('d'))
})
test.each([
  { name: 'saved value is an array', raw: '[1,2,3]' },
  { name: 'saved score is above 100', raw: '{"fastCheapMinSpeed":101,"fastSmartMinSpeed":60,"fastSmartMinQuality":75}' },
])('readThresholds: $name, so the defaults are used', async ({ raw }) => {
  const { db } = await setup()
  await db.insertInto('settings').values({ key: 'tiers.thresholds', value: raw, updated_at: 1 }).execute()
  expect(await readThresholds(db)).toEqual(DEFAULT_THRESHOLDS)
})
test('tierPlan: an admin pin on fast-smart is not checked against the speed and quality thresholds', async () => {
  const { db, usable, deps } = await setupTiers()
  // Model a has quality 70, below the default fast-smart minimum of 75. Only the free tier checks a pin.
  await db.insertInto('tier_settings').values({ namespace: '*', tier: 'fast-smart', pinned_model: X('a'), fallback_models: null, updated_at: deps.now() }).execute()
  expect((await tierPlan(db, usable, 'fast-smart', 'billing.x')).map((m) => m.id)).toEqual(['a', 'd', 'c'].map(X))
})
