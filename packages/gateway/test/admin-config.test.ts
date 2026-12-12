import { expect, test } from 'vitest'
import { configRoutes } from '../src/admin/routes-config'
import type { CatalogSource } from '../src/catalog/sources/types'
import { MIN_RETENTION_DAYS } from '../src/jobs'
import { getSetting, setSetting } from '../src/settings'
import { addUser, signedIn, type Client } from './admin-helpers'
import { makeDeps, model, seed } from './helpers'

const fakeSource: CatalogSource = {
  provider: 'openrouter',
  list: async () => [{ providerModelId: 'vendor/new-one', inputPrice: 1, outputPrice: 2, cachedInputPrice: null, contextWindow: 1000, modalities: ['text'] }],
}

async function setup() {
  const ctx = await makeDeps()
  await seed(ctx.deps)
  await addUser(ctx.deps, 'eng', 'engineer')
  await addUser(ctx.deps, 'view', 'viewer')
  const opts = { adminRoutes: [configRoutes(ctx.deps, { openrouter: fakeSource })] }
  const who = async (email: string) => signedIn(ctx.deps, email, opts)
  const admin = await who('ada@example.com')
  const engineer = await who('eng@example.com')
  const viewer = await who('view@example.com')
  const { client } = await import('./admin-helpers')
  const anon = client(ctx.deps, opts)
  return { ...ctx, admin, engineer, viewer, anon }
}

const call = (c: Client, method: string, path: string, body?: unknown) =>
  method === 'GET' ? c.get(path) : method === 'DELETE' ? c.del(path) : method === 'POST' ? c.post(path, body) : method === 'PUT' ? c.put(path, body ?? {}) : c.patch(path, body ?? {})

// [method, path, lowest role]
const RANK = { viewer: 1, engineer: 2, admin: 3 } as const
const ROUTES: [string, string, 'viewer' | 'engineer' | 'admin'][] = [
  ['GET', '/models', 'engineer'], ['POST', '/models/x/status', 'admin'], ['POST', '/models/x/scores', 'admin'], ['POST', '/models/x/price', 'admin'],
  ['GET', '/tiers', 'engineer'], ['PUT', '/tiers/thresholds', 'admin'], ['PUT', '/tiers/setting', 'admin'],
  ['GET', '/sync', 'engineer'], ['POST', '/sync', 'admin'], ['PUT', '/sync/auto-approve', 'admin'], ['PUT', '/scores/feed', 'admin'],
  // Alert rules and alert events: viewer and engineer may read; only admin may write.
  ['GET', '/alert-rules', 'viewer'], ['POST', '/alert-rules', 'admin'], ['PATCH', '/alert-rules/x', 'admin'], ['DELETE', '/alert-rules/x', 'admin'],
  ['GET', '/alert-events', 'viewer'], ['GET', '/unusual', 'admin'], ['PUT', '/unusual', 'admin'],
  ['GET', '/rules', 'admin'], ['POST', '/rules', 'admin'], ['PATCH', '/rules/x', 'admin'], ['DELETE', '/rules/x', 'admin'], ['POST', '/rules/x/move', 'admin'],
  ['GET', '/rules/enabled', 'admin'], ['PUT', '/rules/enabled', 'admin'], ['GET', '/rules/judge', 'admin'], ['PUT', '/rules/judge', 'admin'], ['POST', '/rules/test', 'admin'],
  ['GET', '/settings', 'admin'], ['PUT', '/settings/retention', 'admin'],
]

test.each(ROUTES)('%s %s: 401 with no session, 403 below the role, allowed at the role', async (method, path, min) => {
  const { admin, engineer, viewer, anon } = await setup()
  const denied = async (c: Client) => (await call(c, method, path, {})).status
  expect(await denied(anon)).toBe(401)
  for (const [who, client] of [['viewer', viewer], ['engineer', engineer]] as const) {
    if (RANK[who] < RANK[min]) expect(await denied(client)).toBe(403)
    else expect([401, 403]).not.toContain(await denied(client))
  }
  expect([401, 403]).not.toContain(await denied(admin))
})

test('GET /models: filters, sources, and a cap that blocks a model now', async () => {
  const { deps, engineer, admin } = await setup()
  await deps.db.insertInto('catalog_models').values([
    model('zenmux/vendor/pending-one', { provider: 'zenmux', status: 'pending' }),
    model('openai/gpt-x', { provider: 'openai', status: 'retired' }),
  ]).execute()
  const all = await (await engineer.get('/models')).json() as any
  expect(all.models).toHaveLength(4)
  expect(all.models[0]).toHaveProperty('priceSource')
  expect(all.models[0]).toHaveProperty('qualitySource')
  expect(all.models.every((m: any) => m.blockedByCap === false)).toBe(true)
  const byStatus = await (await engineer.get('/models?status=pending')).json() as any
  expect(byStatus.models.map((m: any) => m.id)).toEqual(['zenmux/vendor/pending-one'])
  const byProvider = await (await engineer.get('/models?provider=openai')).json() as any
  expect(byProvider.models).toHaveLength(1)
  const byText = await (await engineer.get('/models?q=OPUS')).json() as any
  expect(byText.models.map((m: any) => m.id)).toEqual(['openrouter/anthropic/claude-opus-5.5'])
  // A cap on a model that is spent blocks it.
  await deps.db.insertInto('alert_rules').values({
    id: 'cap1', name: 'cap', kind: 'cap', scope_type: 'model', scope_value: 'openrouter/anthropic/claude-haiku-5.5', metric: 'calls',
    time_window: 'day', threshold: 1, recipients: '[]', notify_owner: 0, enabled: 1, created_at: deps.now(),
  }).execute()
  await deps.db.insertInto('call_logs').values({
    id: 'l1', time: deps.now(), latency_ms: 1, status: 'ok', request_id: null, namespace: null, tier: null, purpose: null,
    actor_type: null, actor_id: null, owner_id: null, token_id: null, provider: 'openrouter', provider_key_label: null,
    model: 'openrouter/anthropic/claude-haiku-5.5', attempts: '[]', attempt_count: 1, rule_id: null, rule_hits: null,
    input_tokens: 1, output_tokens: 1, cached_tokens: 0, cost_usd: 0.1, cost_source: 'computed', error_code: null, metadata: null,
  }).execute()
  const capped = await (await admin.get('/models?q=haiku')).json() as any
  expect(capped.models[0].blockedByCap).toBe(true)
})

test('model status, scores, price: one success and one validation failure each', async () => {
  const { deps, admin } = await setup()
  const id = 'openrouter/anthropic/claude-haiku-5.5'
  expect((await admin.post(`/models/${id}/status`, { status: 'pending' })).status).toBe(200)
  expect((await deps.db.selectFrom('catalog_models').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status).toBe('pending')
  expect((await admin.post(`/models/${id}/status`, { status: 'retired' })).status).toBe(400)
  expect((await admin.post('/models/nope/status', { status: 'active' })).status).toBe(400)

  expect((await admin.post(`/models/${id}/scores`, { quality: 91, speed: null })).status).toBe(200)
  const row = await deps.db.selectFrom('catalog_models').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  expect(row.quality).toBe(91)
  expect(row.quality_source).toBe('admin')
  const bad = await admin.post(`/models/${id}/scores`, { quality: 101 })
  expect(bad.status).toBe(400)
  expect(((await bad.json()) as any).error.code).toBe('invalid_input')
  expect((await admin.post(`/models/${id}/scores`, { quality: 5, extra: 1 })).status).toBe(400)

  const ok = await admin.post(`/models/${id}/price`, { inputPrice: 2, outputPrice: 6 })
  expect(ok.status).toBe(200)
  expect(((await ok.json()) as any).warning).toBeUndefined()
  const zero = await (await admin.post(`/models/${id}/price`, { inputPrice: 0, outputPrice: 0 })).json() as any
  expect(zero.warning).toMatch(/free/i)
  expect((await admin.post(`/models/${id}/price`, { inputPrice: -1, outputPrice: 1 })).status).toBe(400)
})

test('tiers: plan per tier with thresholds and setting rows; thresholds and setting writes', async () => {
  const { deps, engineer, admin } = await setup()
  const start = await (await engineer.get('/tiers')).json() as any
  expect(start.namespace).toBe('*')
  expect(start.thresholds).toEqual({ fastCheapMinSpeed: 70, fastSmartMinSpeed: 60, fastSmartMinQuality: 75 })
  expect(start.tiers.map((t: any) => t.tier)).toEqual(['free', 'cheapest', 'fast-cheap', 'fast-smart', 'smartest'])
  expect(start.tiers.find((t: any) => t.tier === 'smartest').plan[0]).toMatchObject({ id: 'openrouter/anthropic/claude-opus-5.5' })

  expect((await admin.put('/tiers/thresholds', { fastCheapMinSpeed: 50, fastSmartMinSpeed: 40, fastSmartMinQuality: 60 })).status).toBe(200)
  expect(await getSetting(deps.db, 'tiers.thresholds')).toEqual({ fastCheapMinSpeed: 50, fastSmartMinSpeed: 40, fastSmartMinQuality: 60 })
  expect((await admin.put('/tiers/thresholds', { fastCheapMinSpeed: 500, fastSmartMinSpeed: 40, fastSmartMinQuality: 60 })).status).toBe(400)

  const set = await admin.put('/tiers/setting', { namespace: '*', tier: 'cheapest', pinnedModel: 'openrouter/anthropic/claude-opus-5.5', fallbackModels: [] })
  expect(set.status).toBe(200)
  const after = await (await engineer.get('/tiers')).json() as any
  expect(after.tiers.find((t: any) => t.tier === 'cheapest').setting).toMatchObject({ pinnedModel: 'openrouter/anthropic/claude-opus-5.5', fallbackModels: [] })
  expect(after.tiers.find((t: any) => t.tier === 'cheapest').plan[0].id).toBe('openrouter/anthropic/claude-opus-5.5')
  expect((await admin.put('/tiers/setting', { namespace: '*', tier: 'bogus', pinnedModel: null, fallbackModels: [] })).status).toBe(400)
  const ns = await (await engineer.get('/tiers?namespace=billing.invoice-summary')).json() as any
  expect(ns.namespace).toBe('billing.invoice-summary')
})

test('sync: last report, run now with fake sources, auto-approve, score feed attribution', async () => {
  const { deps, engineer, admin } = await setup()
  expect(((await (await engineer.get('/sync')).json()) as any).lastSync).toBeNull()
  const run = await admin.post('/sync')
  expect(run.status).toBe(200)
  const report = await run.json() as any
  expect(report.providers.openrouter).toMatchObject({ ok: true, added: 1 })
  expect((await deps.db.selectFrom('catalog_models').select('id').where('id', '=', 'openrouter/vendor/new-one').executeTakeFirst())).toBeDefined()
  const last = await (await engineer.get('/sync')).json() as any
  expect(last.lastSync.providers.openrouter.added).toBe(1)
  // The attribution is null while the feed is off.
  expect(last.scoreFeedAttribution).toBeNull()

  expect((await admin.put('/sync/auto-approve', { provider: 'openrouter', enabled: true })).status).toBe(200)
  expect(await getSetting(deps.db, 'catalog.auto_approve')).toEqual({ openrouter: true })
  expect((await admin.put('/sync/auto-approve', { provider: 'nope', enabled: true })).status).toBe(400)

  const feed = await (await admin.put('/scores/feed', { feed: 'openrouter-benchmarks' })).json() as any
  expect(feed.feed).toBe('openrouter-benchmarks')
  expect(feed.attribution).toMatch(/\S/)
  expect(((await (await engineer.get('/sync')).json()) as any).scoreFeedAttribution).toBe(feed.attribution)
  const off = await (await admin.put('/scores/feed', { feed: 'off' })).json() as any
  expect(off.attribution).toBeNull()
  expect((await admin.put('/scores/feed', { feed: 'other' })).status).toBe(400)
})

const alertBody = { name: 'big spend', kind: 'alert', scopeType: 'all', scopeValue: null, metric: 'spend', window: 'day', threshold: 50, recipients: ['ops@example.com'], notifyOwner: false }

test('alert rules: create, list, patch, delete, and validation', async () => {
  const { admin } = await setup()
  const made = await admin.post('/alert-rules', alertBody)
  expect(made.status).toBe(200)
  const { id } = await made.json() as any
  const list = await (await admin.get('/alert-rules')).json() as any
  expect(list.rules).toHaveLength(1)
  expect(list.rules[0]).toMatchObject({ id, name: 'big spend', kind: 'alert', recipients: ['ops@example.com'], enabled: true, window: 'day' })
  expect((await admin.patch(`/alert-rules/${id}`, { threshold: 75 })).status).toBe(200)
  expect(((await (await admin.get('/alert-rules')).json()) as any).rules[0].threshold).toBe(75)
  expect((await admin.patch(`/alert-rules/${id}`, { threshold: -1 })).status).toBe(400)
  expect((await admin.patch(`/alert-rules/${id}`, { bogus: 1 })).status).toBe(400)
  expect((await admin.post('/alert-rules', { ...alertBody, recipients: ['not-an-email'] })).status).toBe(400)
  expect((await admin.del(`/alert-rules/${id}`)).status).toBe(200)
  expect((await admin.del(`/alert-rules/${id}`)).status).toBe(400)
})

test('a viewer and an engineer read alert rules and alert events, but cannot write them', async () => {
  const { admin, viewer, engineer, deps } = await setup()
  const { id } = await (await admin.post('/alert-rules', alertBody)).json() as any
  await deps.db.insertInto('alert_events').values({
    id: 'e1', time: deps.now(), state_key: 's', rule_id: id, kind: 'breach', scope: 'all usage', value: 1, threshold: 1, emailed: 1, email_error: null,
  }).execute()
  for (const reader of [viewer, engineer]) {
    expect((await (await reader.get('/alert-rules')).json() as any).rules).toMatchObject([{ id, name: 'big spend' }])
    expect((await (await reader.get('/alert-events')).json() as any).events).toMatchObject([{ id: 'e1', ruleId: id }])
    expect((await reader.post('/alert-rules', alertBody)).status).toBe(403)
    expect((await reader.patch(`/alert-rules/${id}`, { threshold: 1 })).status).toBe(403)
    expect((await reader.del(`/alert-rules/${id}`)).status).toBe(403)
  }
})

test('alert events are paged by limit and cursor', async () => {
  const { deps, admin } = await setup()
  for (let i = 0; i < 5; i++) {
    await deps.db.insertInto('alert_events').values({
      id: `e${i}`, time: deps.now() + i, state_key: 's', rule_id: null, kind: 'breach', scope: 'all usage', value: 1, threshold: 1, emailed: 0, email_error: null,
    }).execute()
  }
  const first = await (await admin.get('/alert-events?limit=2')).json() as any
  expect(first.events.map((e: any) => e.id)).toEqual(['e4', 'e3'])
  expect(first.nextCursor).toBeTruthy()
  const second = await (await admin.get(`/alert-events?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)).json() as any
  expect(second.events.map((e: any) => e.id)).toEqual(['e2', 'e1'])
  const third = await (await admin.get(`/alert-events?limit=2&cursor=${encodeURIComponent(second.nextCursor)}`)).json() as any
  expect(third.events.map((e: any) => e.id)).toEqual(['e0'])
  expect(third.nextCursor).toBeNull()
  expect((await admin.get('/alert-events?limit=0')).status).toBe(400)
  expect((await admin.get('/alert-events?limit=201')).status).toBe(400)
  expect((await admin.get('/alert-events?cursor=junk')).status).toBe(400)
})

test('unusual settings: read and write', async () => {
  const { admin } = await setup()
  expect(await (await admin.get('/unusual')).json()).toEqual({ enabled: true, multiplier: 3, floorUsd: 5 })
  expect((await admin.put('/unusual', { enabled: false, multiplier: 4, floorUsd: 10 })).status).toBe(200)
  expect(await (await admin.get('/unusual')).json()).toEqual({ enabled: false, multiplier: 4, floorUsd: 10 })
  expect((await admin.put('/unusual', { enabled: true, multiplier: 1, floorUsd: 10 })).status).toBe(400)
})

const ruleBody = { name: 'no cards', enabled: true, scopeNamespace: null, kind: 'detect_card', settings: {}, action: 'block' }

test('rules: create, list, patch, move, delete, and validation', async () => {
  const { admin } = await setup()
  const a = ((await (await admin.post('/rules', ruleBody)).json()) as any).id
  const b = ((await (await admin.post('/rules', { ...ruleBody, name: 'second', kind: 'detect_api_key' })).json()) as any).id
  let list = (await (await admin.get('/rules')).json()) as any
  expect(list.rules.map((r: any) => r.id)).toEqual([a, b])
  expect(list.rules[0]).toMatchObject({ name: 'no cards', kind: 'detect_card', action: 'block', enabled: true, position: 1, settings: {} })
  expect((await admin.patch(`/rules/${a}`, { action: 'flag' })).status).toBe(200)
  expect((await admin.patch(`/rules/${a}`, { action: 'nope' })).status).toBe(400)
  expect((await admin.post('/rules', { ...ruleBody, kind: 'max_input_tokens', settings: { limit: 0 } })).status).toBe(400)
  expect((await admin.post('/rules', { ...ruleBody, extra: 1 })).status).toBe(400)
  expect((await admin.post(`/rules/${b}/move`, { position: 1 })).status).toBe(200)
  list = (await (await admin.get('/rules')).json()) as any
  expect(list.rules.map((r: any) => r.id)).toEqual([b, a])
  expect(list.rules.find((r: any) => r.id === a).action).toBe('flag')
  expect((await admin.post(`/rules/${b}/move`, { position: 9 })).status).toBe(400)
  expect((await admin.del(`/rules/${a}`)).status).toBe(200)
  expect((await admin.del(`/rules/${a}`)).status).toBe(400)
})

test('rules enabled switch', async () => {
  const { admin } = await setup()
  expect(await (await admin.get('/rules/enabled')).json()).toEqual({ enabled: false })
  expect((await admin.put('/rules/enabled', { enabled: true })).status).toBe(200)
  expect(await (await admin.get('/rules/enabled')).json()).toEqual({ enabled: true })
  expect((await admin.put('/rules/enabled', { enabled: 'yes' })).status).toBe(400)
})

test('rules judge: the model list leaves out the anthropic provider, and a model outside it is refused', async () => {
  const { deps, admin } = await setup()
  await deps.db.insertInto('catalog_models').values([
    model('anthropic/claude-haiku-5.5', { provider: 'anthropic' }),
    model('openai/gpt-x', { provider: 'openai', status: 'pending' }),
    model('google/gem', { provider: 'google' }),
  ]).execute()
  const got = await (await admin.get('/rules/judge')).json() as any
  expect(got.settings).toMatchObject({ adapter: 'chat', model: null })
  expect(got.models.map((m: any) => m.id)).toEqual(['google/gem', 'openrouter/anthropic/claude-haiku-5.5', 'openrouter/anthropic/claude-opus-5.5'])
  const settings = { ...got.settings, model: 'google/gem' }
  expect((await admin.put('/rules/judge', settings)).status).toBe(200)
  expect(((await (await admin.get('/rules/judge')).json()) as any).settings.model).toBe('google/gem')
  for (const bad of ['anthropic/claude-haiku-5.5', 'openai/gpt-x', 'nope/none']) {
    const res = await admin.put('/rules/judge', { ...settings, model: bad })
    expect(res.status).toBe(400)
  }
  expect((await admin.put('/rules/judge', { ...settings, timeoutMs: 5 })).status).toBe(400)
  expect((await admin.put('/rules/judge', { ...settings, extra: 1 })).status).toBe(400)
})

test('rules test: reports a hit without writing a log row', async () => {
  const { deps, admin } = await setup()
  const body = (text: string) => ({ namespace: 'billing.invoice-summary', model: 'openrouter/anthropic/claude-haiku-5.5', purpose: null, maxOutputTokens: null, messages: [{ role: 'user', content: text }] })
  await admin.post('/rules', ruleBody)
  const hit = await (await admin.post('/rules/test', body('card 4111 1111 1111 1111 please'))).json() as any
  expect(hit.blockedBy).toBeTruthy()
  expect(hit.hits[0]).toMatchObject({ kind: 'detect_card', action: 'block' })
  const clean = await (await admin.post('/rules/test', body('hello there'))).json() as any
  expect(clean).toMatchObject({ hits: [], blockedBy: null })
  expect(await deps.db.selectFrom('call_logs').select('id').execute()).toHaveLength(0)
  expect((await admin.post('/rules/test', { namespace: 'x' })).status).toBe(400)
})

test('settings: read shows no secret, and the retention floor holds', async () => {
  const { deps, admin } = await setup()
  const secret = 'oidc-secret-value-777'
  const emailSecret = 'email-api-key-888'
  deps.email = { name: 'resend', send: async () => {}, apiKey: emailSecret } as any
  deps.emailFrom = 'gateway@example.com'
  deps.publicUrl = 'https://gw.example.com'
  deps.oidc = { google: { clientSecret: secret, authUrl: () => new URL('https://x.example'), exchange: async () => ({ email: null, emailVerified: false, name: null }) } as any }
  const res = await admin.get('/settings')
  const text = await res.text()
  expect(text).not.toContain(secret)
  expect(text).not.toContain(emailSecret)
  expect(JSON.parse(text)).toMatchObject({
    retentionDays: 400, minRetentionDays: MIN_RETENTION_DAYS,
    address: { value: 'https://gw.example.com', fromServer: true },
    email: { fromServer: true, sender: 'resend', from: 'gateway@example.com', works: true },
  })
  expect(JSON.parse(text).sso[0]).toMatchObject({ provider: 'google', fromServer: true, on: true, returnAddress: 'https://gw.example.com/admin/api/signin/oidc/google/callback' })

  expect((await admin.put('/settings/retention', { days: 90 })).status).toBe(200)
  expect(await getSetting(deps.db, 'logs.retention_days')).toBe(90)
  const low = await admin.put('/settings/retention', { days: MIN_RETENTION_DAYS - 1 })
  expect(low.status).toBe(400)
  expect(((await low.json()) as any).error.message).toContain(String(MIN_RETENTION_DAYS))
  expect(await getSetting(deps.db, 'logs.retention_days')).toBe(90)
  expect((await admin.put('/settings/retention', { days: 'many' })).status).toBe(400)
  expect((await admin.put('/settings/retention', { days: 40.5 })).status).toBe(400)
})

test('settings with no email and no oidc', async () => {
  const { deps, admin } = await setup()
  await setSetting(deps.db, 'logs.retention_days', 100, deps.now())
  // Sign-in used a fake sender. Take it away for this check.
  deps.email = null; deps.emailFrom = null; deps.publicUrl = null
  const body = await (await admin.get('/settings')).json() as any
  expect(body).toMatchObject({ retentionDays: 100, email: { sender: null, works: false }, address: { value: null } })
  expect(body.sso.every((s: any) => !s.on)).toBe(true)
})

test('alert rules GET returns keyLimits for active keys with caps, excluding revoked and no-cap', async () => {
  const { deps, viewer } = await setup()
  const now = deps.now()
  // Active key with daily cap — should appear.
  await deps.db.insertInto('gateway_tokens').values({
    id: 'k1', token_hash: 'hash1', label: 'beta key', actor_type: 'human', actor_id: 'user-alpha', owner_id: null,
    allowed_namespaces: '["*"]', allowed_tiers: null, allowed_models: null,
    daily_cap_usd: 0.75, monthly_cap_usd: null, expires_at: now + 86_400_000, revoked_at: null, created_at: now - 1000,
  }).execute()
  // Revoked key with a cap — should not appear.
  await deps.db.insertInto('gateway_tokens').values({
    id: 'k2', token_hash: 'hash2', label: 'old key', actor_type: 'human', actor_id: 'user-beta', owner_id: null,
    allowed_namespaces: '["*"]', allowed_tiers: null, allowed_models: null,
    daily_cap_usd: 5, monthly_cap_usd: 100, expires_at: now + 86_400_000, revoked_at: now - 500, created_at: now - 2000,
  }).execute()
  // Active key with no cap — should not appear.
  await deps.db.insertInto('gateway_tokens').values({
    id: 'k3', token_hash: 'hash3', label: 'unlimited key', actor_type: 'human', actor_id: 'user-gamma', owner_id: null,
    allowed_namespaces: '["*"]', allowed_tiers: null, allowed_models: null,
    daily_cap_usd: null, monthly_cap_usd: null, expires_at: now + 86_400_000, revoked_at: null, created_at: now - 3000,
  }).execute()
  const { keyLimits } = await (await viewer.get('/alert-rules')).json() as any
  expect(keyLimits).toHaveLength(1)
  expect(keyLimits[0]).toMatchObject({ label: 'beta key', caller: 'user-alpha', dailyUsd: 0.75 })
  expect(keyLimits[0].monthlyUsd).toBeNull()
})

test('alert rules GET includes current spend for the rule window', async () => {
  const { deps, admin } = await setup()
  // Rule with scope 'all' and day window.
  await admin.post('/alert-rules', { ...alertBody, name: 'all daily spend', scopeType: 'all', metric: 'spend', window: 'day' })
  const now = deps.now()
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000
  // Two call_logs rows today summing to 0.75.
  await deps.db.insertInto('call_logs').values([
    { id: 'cl1', time: dayStart + 1000, latency_ms: 1, status: 'ok', request_id: null, namespace: null, tier: null, purpose: null,
      actor_type: null, actor_id: null, owner_id: null, token_id: null, provider: 'openrouter', provider_key_label: null,
      model: 'openrouter/anthropic/claude-haiku-5.5', attempts: '[]', attempt_count: 1, rule_id: null, rule_hits: null,
      input_tokens: 10, output_tokens: 20, cached_tokens: 0, cost_usd: 0.25, cost_source: 'computed', error_code: null, metadata: null, },
    { id: 'cl2', time: dayStart + 2000, latency_ms: 1, status: 'ok', request_id: null, namespace: null, tier: null, purpose: null,
      actor_type: null, actor_id: null, owner_id: null, token_id: null, provider: 'openrouter', provider_key_label: null,
      model: 'openrouter/anthropic/claude-haiku-5.5', attempts: '[]', attempt_count: 1, rule_id: null, rule_hits: null,
      input_tokens: 10, output_tokens: 20, cached_tokens: 0, cost_usd: 0.5, cost_source: 'computed', error_code: null, metadata: null, },
  ]).execute()
  const { rules } = await (await admin.get('/alert-rules')).json() as any
  const rule = rules.find((r: any) => r.name === 'all daily spend')
  expect(rule.current).toBe(0.75)
  // A wildcard scope returns current null (no query).
  await admin.post('/alert-rules', { ...alertBody, name: 'wildcard spend', scopeType: 'provider', scopeValue: '*', metric: 'spend', window: 'day' })
  const allRules = await (await admin.get('/alert-rules')).json() as any
  const wildcard = allRules.rules.find((r: any) => r.name === 'wildcard spend')
  expect(wildcard.current).toBeNull()
})
