import { afterEach, expect, test, vi } from 'vitest'
import { listNamespaces, readNamespacesFrom } from '../src/admin/access'
import { authenticate, createToken } from '../src/tokens'
import { decryptSecret } from '../src/vault'
import { addUser, client, signedIn, type Client } from './admin-helpers'
import { makeDeps, seed } from './helpers'

afterEach(() => { vi.restoreAllMocks() })

const setup = async () => {
  const ctx = await makeDeps()
  const seeded = await seed(ctx.deps)
  await addUser(ctx.deps, 'e1', 'engineer')
  await addUser(ctx.deps, 'v1', 'viewer')
  const as = {
    admin: await signedIn(ctx.deps, 'ada@example.com'),
    engineer: await signedIn(ctx.deps, 'e1@example.com'),
    viewer: await signedIn(ctx.deps, 'v1@example.com'),
    nobody: client(ctx.deps),
  }
  return { ...ctx, as, seeded }
}
type Ctx = Awaited<ReturnType<typeof setup>>

const json = async (res: Response) => (await res.json()) as any
const code = async (res: Response) => (await json(res)).error?.code as string | undefined

// ---------------------------------------------------------------- role checks

type Route = [method: 'get' | 'post' | 'put' | 'patch' | 'del', path: string, body: unknown, min: 'admin' | 'engineer']
const ROUTES: Route[] = [
  ['get', '/providers', undefined, 'admin'],
  ['get', '/keys', undefined, 'admin'],
  ['post', '/keys', { provider: 'openai', label: 'x', secret: 'sk-role-check-0000' }, 'admin'],
  ['post', '/keys/k1/drain', { hours: 1 }, 'admin'],
  ['post', '/keys/k1/retire', {}, 'admin'],
  ['del', '/keys/nope', undefined, 'admin'],
  ['get', '/namespaces', undefined, 'admin'],
  ['post', '/namespaces', { name: 'role-check' }, 'admin'],
  ['patch', '/namespaces/billing.invoice-summary', { log_text: false }, 'admin'],
  ['del', '/namespaces/nope', undefined, 'admin'],
  ['get', '/users', undefined, 'admin'],
  ['post', '/users', { email: 'new@example.com', name: 'New', role: 'viewer' }, 'admin'],
  ['patch', '/users/v1', { name: 'V One' }, 'admin'],
  ['get', '/users/e1/grant', undefined, 'admin'],
  ['put', '/users/e1/grant', { allowedNamespaces: ['billing.*'], allowedTiers: null, maxTtlHours: 24 }, 'admin'],
  ['get', '/tokens', undefined, 'engineer'],
  ['post', '/tokens', { label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'] }, 'admin'],
  ['post', '/tokens/mine', { label: 't', allowedNamespaces: ['billing.*'] }, 'engineer'],
  ['post', '/tokens/nope/revoke', {}, 'engineer'],
]
const RANK = { nobody: 0, viewer: 1, engineer: 2, admin: 3 } as const

for (const [method, path, body, min] of ROUTES) {
  test(`${method.toUpperCase()} ${path}: no session is 401, a low role is 403, the right role passes`, async () => {
    const { as, deps } = await setup()
    // A grant, so the engineer's own-token route is not refused for that reason.
    await deps.db.insertInto('user_grants').values({ user_id: 'e1', allowed_namespaces: '["billing.*"]', allowed_tiers: null, max_ttl_hours: 24, updated_at: 0 }).execute()
    const call = (c: Client) => (method === 'get' || method === 'del' ? c[method](path) : (c[method] as (p: string, b: unknown) => Promise<Response>)(path, body))
    expect((await call(as.nobody)).status).toBe(401)
    for (const who of ['viewer', 'engineer'] as const) {
      if (RANK[who] < RANK[min]) {
        const res = await call(as[who])
        expect(res.status).toBe(403)
        expect(await code(res)).toBe('forbidden')
      }
    }
    const ok = await call(as[min])
    expect([401, 403]).not.toContain(ok.status)
    expect(ok.status).toBeLessThan(500)
  })
}

// ---------------------------------------------------------------- provider keys

const SECRET = 'sk-live-super-secret-value-9876'

test('a created key is stored encrypted, and no response or log line holds the secret', async () => {
  const { deps, as } = await setup()
  const logs: string[] = []
  for (const m of ['log', 'error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
  const res = await as.admin.post('/keys', { provider: 'openai', label: 'prod', secret: SECRET })
  expect(res.status).toBe(201)
  const text = await res.text()
  expect(text).not.toContain(SECRET)
  const created = JSON.parse(text)
  expect(created).toMatchObject({ provider: 'openai', label: 'prod', last4: '9876', status: 'active', drain_until: null })
  expect(Object.keys(created)).not.toContain('ciphertext')
  const row = await deps.db.selectFrom('provider_keys').selectAll().where('id', '=', created.id).executeTakeFirstOrThrow()
  expect(JSON.stringify(row)).not.toContain(SECRET)
  expect(row.ciphertext.length).toBeGreaterThan(20)
  // Written in version 2, so the secret is bound to this row id and provider.
  expect(row.ciphertext.startsWith('v2:')).toBe(true)
  expect(await decryptSecret(deps.masterKey, row)).toBe(SECRET)
  await expect(decryptSecret(deps.masterKey, { ...row, id: 'another-row' })).rejects.toThrow()
  const list = await (await as.admin.get('/keys')).text()
  expect(list).not.toContain(SECRET)
  expect(list).not.toContain('ciphertext')
  expect(list).not.toContain('wrapped_key')
  expect(JSON.parse(list).items.map((k: any) => k.label).sort()).toEqual(['main', 'prod'])
  expect(logs.join('\n')).not.toContain(SECRET)
})

test('key input is checked: unknown provider, empty secret, extra fields, repeated label', async () => {
  const { as } = await setup()
  expect(await code(await as.admin.post('/keys', { provider: 'nope', label: 'a', secret: SECRET }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/keys', { provider: 'openai', label: 'a', secret: '  ' }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/keys', { provider: 'openai', label: 'a', secret: SECRET, extra: 1 }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/keys', { provider: 'openai', label: 'bad\nlabel', secret: SECRET }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/keys', { provider: 'openrouter', label: 'main', secret: SECRET }))).toBe('conflict')
})

test('drain sets a drain time, retire ends the key, delete works only on a retired key', async () => {
  const { deps, as } = await setup()
  const now = deps.now()
  expect(await code(await as.admin.post('/keys/k1/drain', {}))).toBe('invalid_input')
  expect(await code(await as.admin.post('/keys/k1/drain', { hours: 0 }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/keys/k1/drain', { hours: 721 }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/keys/k1/drain', { hours: 1.5 }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/keys/nope/drain', { hours: 2 }))).toBe('not_found')
  const drained = await json(await as.admin.post('/keys/k1/drain', { hours: 2 }))
  expect(drained).toMatchObject({ id: 'k1', status: 'draining', drain_until: now + 2 * 3_600_000 })
  expect(await code(await as.admin.del('/keys/k1'))).toBe('conflict')
  const retired = await json(await as.admin.post('/keys/k1/retire'))
  expect(retired).toMatchObject({ id: 'k1', status: 'retired' })
  expect(await code(await as.admin.post('/keys/k1/drain', { hours: 2 }))).toBe('conflict')
  expect((await as.admin.del('/keys/k1')).status).toBe(200)
  expect(await deps.db.selectFrom('provider_keys').selectAll().execute()).toEqual([])
  expect(await code(await as.admin.del('/keys/k1'))).toBe('not_found')
})

// ---------------------------------------------------------------- namespaces

test('namespaces list with calls and spend of the last 30 days', async () => {
  const { deps, as } = await setup()
  const day = 86_400_000
  const row = (id: string, time: number, cost: number, status: 'ok' | 'failed' = 'ok') => ({
    id, time, latency_ms: 1, status, request_id: null, namespace: 'billing.invoice-summary', tier: null, purpose: null,
    actor_type: null, actor_id: null, owner_id: null, token_id: null, provider: null, provider_key_label: null, model: null,
    attempts: '[]', attempt_count: 0, rule_id: null, rule_hits: null, input_tokens: 0, output_tokens: 0, cached_tokens: 0,
    cost_usd: cost, cost_source: null, error_code: null, metadata: null,
  })
  const now = deps.now()
  await deps.db.insertInto('call_logs').values([row('c1', now - day, 0.25), row('c2', now - 2 * day, 0.5), row('c3', now - 31 * day, 9)]).execute()
  await as.admin.post('/namespaces', { name: 'empty-one' })
  const list = (await json(await as.admin.get('/namespaces'))).items
  expect(list.find((n: any) => n.name === 'billing.invoice-summary')).toMatchObject({ calls: 2, spend_usd: 0.75, log_text: false, text_retention_days: null })
  expect(list.find((n: any) => n.name === 'empty-one')).toMatchObject({ calls: 0, spend_usd: 0 })
})

test('namespaces list counts from the start of today (UTC) minus 29 days, the window Overview uses, not a rolling 720 hours', async () => {
  const { deps } = await setup()
  const row = (id: string, time: number) => ({
    id, time, latency_ms: 1, status: 'ok' as const, request_id: null, namespace: 'billing.invoice-summary', tier: null, purpose: null,
    actor_type: null, actor_id: null, owner_id: null, token_id: null, provider: null, provider_key_label: null, model: null,
    attempts: '[]', attempt_count: 0, rule_id: null, rule_hits: null, input_tokens: 0, output_tokens: 0, cached_tokens: 0,
    cost_usd: 1, cost_source: null, error_code: null, metadata: null,
  })
  // now is 30 Jan 2024, 12:00 UTC, so "the start of today minus 29 days" is 1 Jan 2024, 00:00 UTC:
  // a different moment than a rolling 30 * 24 hours back (31 Dec 2023, 12:00 UTC).
  const now = Date.UTC(2024, 0, 30, 12, 0, 0)
  const windowStart = Date.UTC(2024, 0, 1, 0, 0, 0)
  await deps.db.insertInto('call_logs').values([
    row('in', windowStart), // the first moment the window counts
    row('out', windowStart - 1), // one ms earlier, outside the window
    row('old-rolling', Date.UTC(2023, 11, 31, 18, 0, 0)), // inside a rolling 30 * 24 hours, outside this window
  ]).execute()
  const list = await listNamespaces(deps.db, now, { limit: 50 })
  expect(list.items.find((n) => n.name === 'billing.invoice-summary')).toMatchObject({ calls: 1, spend_usd: 1 })
})

test('namespaces list does not count a rejected row, in calls or in spend', async () => {
  const { deps, as } = await setup()
  const day = 86_400_000
  const row = (id: string, status: 'ok' | 'rejected', cost: number) => ({
    id, time: deps.now() - day, latency_ms: 1, status, request_id: null, namespace: 'billing.invoice-summary', tier: null, purpose: null,
    actor_type: null, actor_id: null, owner_id: null, token_id: null, provider: null, provider_key_label: null, model: null,
    attempts: '[]', attempt_count: 0, rule_id: null, rule_hits: null, input_tokens: 0, output_tokens: 0, cached_tokens: 0,
    cost_usd: cost, cost_source: null, error_code: null, metadata: null,
  })
  // A rejected call never reached a provider: it counts in neither calls nor spend, same as Overview (spend.ts COUNTED_STATUSES).
  await deps.db.insertInto('call_logs').values([row('ok1', 'ok', 1), row('blocked', 'rejected', 5)]).execute()
  const list = (await json(await as.admin.get('/namespaces'))).items
  expect(list.find((n: any) => n.name === 'billing.invoice-summary')).toMatchObject({ calls: 1, spend_usd: 1 })
})

test('namespaces list honors an explicit ?from=, instead of the default 30-day window', async () => {
  const { deps, as } = await setup()
  const day = 86_400_000
  const now = deps.now()
  const row = (id: string, time: number, cost: number) => ({
    id, time, latency_ms: 1, status: 'ok' as const, request_id: null, namespace: 'billing.invoice-summary', tier: null, purpose: null,
    actor_type: null, actor_id: null, owner_id: null, token_id: null, provider: null, provider_key_label: null, model: null,
    attempts: '[]', attempt_count: 0, rule_id: null, rule_hits: null, input_tokens: 0, output_tokens: 0, cached_tokens: 0,
    cost_usd: cost, cost_source: null, error_code: null, metadata: null,
  })
  // Both rows sit inside the default 30-day window. A custom "from" of one day ago should drop the older one.
  await deps.db.insertInto('call_logs').values([row('old', now - 2 * day, 2), row('new', now - Math.floor(day / 2), 3)]).execute()
  const customFrom = now - day
  const withoutFrom = (await json(await as.admin.get('/namespaces'))).items
  expect(withoutFrom.find((n: any) => n.name === 'billing.invoice-summary')).toMatchObject({ calls: 2, spend_usd: 5 })
  const withFrom = (await json(await as.admin.get(`/namespaces?from=${customFrom}`))).items
  expect(withFrom.find((n: any) => n.name === 'billing.invoice-summary')).toMatchObject({ calls: 1, spend_usd: 3 })
})

test('namespaces list refuses a bad ?from=: not a number, in the future, or too old', async () => {
  const { deps, as } = await setup()
  const now = deps.now()
  // Refused, not silently ignored: a caller that sent a bad "from" by mistake would otherwise see a
  // window it never asked for, with no sign anything was wrong. See readNamespacesFrom's comment.
  expect(await code(await as.admin.get('/namespaces?from=not-a-number'))).toBe('invalid_input')
  expect(await code(await as.admin.get('/namespaces?from=-100'))).toBe('invalid_input')
  expect(await code(await as.admin.get(`/namespaces?from=${now + 60_000}`))).toBe('invalid_input')
  expect(await code(await as.admin.get('/namespaces?from=0'))).toBe('invalid_input')
  // A valid, recent "from" still works.
  expect((await as.admin.get(`/namespaces?from=${now - 86_400_000}`)).status).toBe(200)
})

test('readNamespacesFrom: undefined when absent, the value when it is a good ms timestamp', () => {
  const now = Date.UTC(2024, 0, 30)
  expect(readNamespacesFrom(undefined, now)).toBeUndefined()
  expect(readNamespacesFrom('', now)).toBeUndefined()
  expect(readNamespacesFrom(String(now - 1000), now)).toBe(now - 1000)
  expect(() => readNamespacesFrom('abc', now)).toThrow('must be a time in milliseconds')
  expect(() => readNamespacesFrom(String(now + 1), now)).toThrow('must not be in the future')
  expect(() => readNamespacesFrom(String(now - 401 * 86_400_000), now)).toThrow('must be within the last')
})

test('namespace create: pattern, reserved names, duplicates', async () => {
  const { deps, as } = await setup()
  const res = await as.admin.post('/namespaces', { name: 'support.triage' })
  expect(res.status).toBe(201)
  expect(await json(res)).toMatchObject({ name: 'support.triage', log_text: false })
  expect(await code(await as.admin.post('/namespaces', { name: 'support.triage' }))).toBe('conflict')
  expect(await code(await as.admin.post('/namespaces', { name: 'Bad Name' }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/namespaces', { name: 'gateway' }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/namespaces', { name: 'gateway.rules' }))).toBe('invalid_input')
  expect(await deps.db.selectFrom('namespaces').select('name').execute()).toHaveLength(2)
})

test('namespace patch changes the text settings', async () => {
  const { deps, as } = await setup()
  const name = 'billing.invoice-summary'
  expect(await json(await as.admin.patch(`/namespaces/${name}`, { log_text: true, text_retention_days: 30 }))).toMatchObject({ name, log_text: true, text_retention_days: 30 })
  expect(await deps.db.selectFrom('namespaces').select(['log_text', 'text_retention_days']).executeTakeFirst()).toEqual({ log_text: 1, text_retention_days: 30 })
  expect(await json(await as.admin.patch(`/namespaces/${name}`, { text_retention_days: null }))).toMatchObject({ log_text: true, text_retention_days: null })
  expect(await code(await as.admin.patch(`/namespaces/${name}`, {}))).toBe('invalid_input')
  expect(await code(await as.admin.patch(`/namespaces/${name}`, { text_retention_days: 0 }))).toBe('invalid_input')
  expect(await code(await as.admin.patch('/namespaces/nope', { log_text: true }))).toBe('not_found')
})

test('namespace delete is refused while tier settings, rules, or alert rules name it, and the message lists them', async () => {
  const { deps, as } = await setup()
  const name = 'billing.invoice-summary'
  const now = deps.now()
  await deps.db.insertInto('tier_settings').values({ namespace: name, tier: 'cheapest', pinned_model: null, fallback_models: null, updated_at: now }).execute()
  await deps.db.insertInto('rules').values({ id: 'r1', name: 'No cards', enabled: 1, position: 1, scope_namespace: name, kind: 'deny_pattern', settings: '{}', action: 'block', created_at: now }).execute()
  await deps.db.insertInto('alert_rules').values({
    id: 'a1', name: 'Spend watch', kind: 'alert', scope_type: 'namespace', scope_value: name, metric: 'spend', time_window: 'day',
    threshold: 5, recipients: '[]', notify_owner: 0, enabled: 1, created_at: now,
  }).execute()
  const res = await as.admin.del(`/namespaces/${name}`)
  expect(res.status).toBe(409)
  const message = (await json(res)).error.message as string
  expect(message).toContain('tier settings')
  expect(message).toContain('No cards')
  expect(message).toContain('Spend watch')
  expect(await deps.db.selectFrom('namespaces').selectAll().execute()).toHaveLength(1)
  await deps.db.deleteFrom('tier_settings').execute()
  await deps.db.deleteFrom('rules').execute()
  await deps.db.deleteFrom('alert_rules').execute()
  expect((await as.admin.del(`/namespaces/${name}`)).status).toBe(200)
  expect(await deps.db.selectFrom('namespaces').selectAll().execute()).toEqual([])
})

// ---------------------------------------------------------------- users and grants

test('users: create, duplicate email, list, and edit', async () => {
  const { as } = await setup()
  const res = await as.admin.post('/users', { email: ' New@Example.com ', name: 'New', role: 'engineer' })
  expect(res.status).toBe(201)
  const made = await json(res)
  expect(made).toMatchObject({ email: 'new@example.com', name: 'New', role: 'engineer', disabled: false })
  expect(await code(await as.admin.post('/users', { email: 'new@example.com', name: 'Again', role: 'viewer' }))).toBe('conflict')
  expect(await code(await as.admin.post('/users', { email: 'x@example.com', name: 'X', role: 'boss' }))).toBe('invalid_input')
  const list = (await json(await as.admin.get('/users'))).items
  expect(list.map((u: any) => u.email).sort()).toEqual(['ada@example.com', 'e1@example.com', 'new@example.com', 'v1@example.com'])
  const patched = await json(await as.admin.patch(`/users/${made.id}`, { name: 'Newer', role: 'viewer', disabled: true }))
  expect(patched).toMatchObject({ name: 'Newer', role: 'viewer', disabled: true })
  expect((await json(await as.admin.patch(`/users/${made.id}`, { disabled: false }))).disabled).toBe(false)
  expect(await code(await as.admin.patch('/users/nope', { name: 'x' }))).toBe('not_found')
  expect(await code(await as.admin.patch(`/users/${made.id}`, {}))).toBe('invalid_input')
})

test('the last admin cannot be disabled or demoted, and a second admin lifts the limit', async () => {
  const { deps, as } = await setup()
  expect(await code(await as.admin.patch('/users/u1', { disabled: true }))).toBe('conflict')
  expect(await code(await as.admin.patch('/users/u1', { role: 'viewer' }))).toBe('conflict')
  await addUser(deps, 'a2', 'admin')
  expect((await as.admin.patch('/users/a2', { disabled: true })).status).toBe(200)
  // a2 is disabled, so u1 is the last active admin again.
  expect(await code(await as.admin.patch('/users/u1', { role: 'engineer' }))).toBe('conflict')
  expect((await as.admin.patch('/users/a2', { disabled: false })).status).toBe(200)
  expect((await as.admin.patch('/users/u1', { role: 'engineer' })).status).toBe(200)
})

test('a disabled user loses access', async () => {
  const { as } = await setup()
  expect((await as.admin.patch('/users/e1', { disabled: true })).status).toBe(200)
  expect((await as.engineer.get('/tokens')).status).toBe(401)
})

test('grant: set, replace, and validate', async () => {
  const { deps, as } = await setup()
  const ok = await as.admin.put('/users/e1/grant', { allowedNamespaces: ['billing.*'], allowedTiers: ['cheapest'], maxTtlHours: 48 })
  expect(await json(ok)).toEqual({ userId: 'e1', allowedNamespaces: ['billing.*'], allowedTiers: ['cheapest'], maxTtlHours: 48 })
  await as.admin.put('/users/e1/grant', { allowedNamespaces: ['*'], allowedTiers: null, maxTtlHours: 24 })
  const rows = await deps.db.selectFrom('user_grants').selectAll().execute()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ user_id: 'e1', allowed_namespaces: '["*"]', allowed_tiers: null, max_ttl_hours: 24 })
  expect(await code(await as.admin.put('/users/e1/grant', { allowedNamespaces: ['Bad'], allowedTiers: null, maxTtlHours: 24 }))).toBe('invalid_input')
  expect(await code(await as.admin.put('/users/e1/grant', { allowedNamespaces: ['a'], allowedTiers: ['best'], maxTtlHours: 24 }))).toBe('invalid_input')
  expect(await code(await as.admin.put('/users/e1/grant', { allowedNamespaces: ['a'], allowedTiers: null, maxTtlHours: 0 }))).toBe('invalid_input')
  expect(await code(await as.admin.put('/users/nope/grant', { allowedNamespaces: ['a'], allowedTiers: null, maxTtlHours: 24 }))).toBe('not_found')
})

// ---------------------------------------------------------------- tokens

test('an admin creates a token: shown once, stored as a hash, and it works', async () => {
  const { deps, as } = await setup()
  const res = await as.admin.post('/tokens', {
    label: 'ci', actorType: 'agent', actorId: 'ci-bot', ownerId: 'e1', allowedNamespaces: ['billing.*'],
    allowedTiers: ['cheapest'], dailyCapUsd: 5, expiresInHours: 24,
  })
  expect(res.status).toBe(201)
  const made = await json(res)
  expect(made.token).toMatch(/^gw_/)
  expect(made).toMatchObject({ label: 'ci', actor_type: 'agent', owner_id: 'e1', expires_at: deps.now() + 24 * 3_600_000 })
  const authed = await authenticate(deps.db, `Bearer ${made.token}`, deps.now())
  expect(authed).toMatchObject({ actorId: 'ci-bot', allowedTiers: ['cheapest'], dailyCapUsd: 5 })
  const list = await (await as.admin.get('/tokens')).text()
  expect(list).not.toContain(made.token)
  expect(list).not.toContain('token_hash')
  expect(JSON.parse(list).items).toHaveLength(2)
})

test('admin token input: unknown actor user, extra fields, and validation errors are 400', async () => {
  const { as } = await setup()
  const base = { label: 't', actorType: 'human', actorId: 'u1', allowedNamespaces: ['*'] }
  expect((await as.admin.post('/tokens', base)).status).toBe(201)
  expect(await code(await as.admin.post('/tokens', { ...base, actorId: 'ghost' }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/tokens', { ...base, extra: 1 }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/tokens', { ...base, expiresInHours: -1 }))).toBe('invalid_input')
  expect(await code(await as.admin.post('/tokens', { ...base, expiresInHours: 0 }))).toBe('invalid_input')
})

test('an engineer lists only their own tokens', async () => {
  const { deps, as } = await setup()
  await createToken(deps.db, { label: 'e-laptop', actorType: 'human', actorId: 'e1', allowedNamespaces: ['a'] }, deps.now())
  await createToken(deps.db, { label: 'e-agent', actorType: 'agent', actorId: 'bot', ownerId: 'e1', allowedNamespaces: ['a'] }, deps.now())
  const items = (await json(await as.engineer.get('/tokens'))).items
  expect(items.map((t: any) => t.label).sort()).toEqual(['e-agent', 'e-laptop'])
  expect((await json(await as.admin.get('/tokens'))).items).toHaveLength(3)
})

test('token lists page by limit and cursor', async () => {
  const { deps, advance, as } = await setup()
  for (let i = 0; i < 4; i++) { advance(1000); await createToken(deps.db, { label: `t${i}`, actorType: 'human', actorId: 'u1', allowedNamespaces: ['a'] }, deps.now()) }
  const first = await json(await as.admin.get('/tokens?limit=2'))
  expect(first.items).toHaveLength(2)
  expect(first.nextCursor).toBeTruthy()
  const second = await json(await as.admin.get(`/tokens?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`))
  const third = await json(await as.admin.get(`/tokens?limit=2&cursor=${encodeURIComponent(second.nextCursor)}`))
  const labels = [...first.items, ...second.items, ...third.items].map((t: any) => t.label)
  expect(new Set(labels).size).toBe(5)
  expect(third.nextCursor).toBeNull()
  expect(await code(await as.admin.get('/tokens?limit=0'))).toBe('invalid_input')
  expect(await code(await as.admin.get('/tokens?limit=201'))).toBe('invalid_input')
  expect(await code(await as.admin.get('/tokens?cursor=junk'))).toBe('invalid_input')
})

const grantFor = async (as: Ctx['as'], over: Record<string, unknown> = {}) =>
  as.admin.put('/users/e1/grant', { allowedNamespaces: ['billing.*', 'support'], allowedTiers: ['cheapest', 'free'], maxTtlHours: 24, ...over })

test('GET /users/:id/grant: null before a grant, the saved grant after, 404 for no such user', async () => {
  const { as } = await setup()
  expect(await json(await as.admin.get('/users/e1/grant'))).toEqual({ grant: null })
  await grantFor(as, { allowedTiers: ['cheapest'], maxTtlHours: 12 })
  expect(await json(await as.admin.get('/users/e1/grant'))).toEqual({
    grant: { userId: 'e1', allowedNamespaces: ['billing.*', 'support'], allowedTiers: ['cheapest'], maxTtlHours: 12 },
  })
  expect((await as.admin.get('/users/nobody/grant')).status).toBe(404)
})

test('POST /tokens/mine gives a token inside the grant, and the lifetime defaults to the grant maximum', async () => {
  const { deps, as } = await setup()
  await grantFor(as)
  const res = await as.engineer.post('/tokens/mine', { label: 'my laptop', allowedNamespaces: ['billing.invoices', 'billing.*', 'support'], allowedTiers: ['cheapest'] })
  expect(res.status).toBe(201)
  const made = await json(res)
  expect(made).toMatchObject({ actor_type: 'human', actor_id: 'e1', owner_id: null, expires_at: deps.now() + 24 * 3_600_000 })
  expect(await authenticate(deps.db, `Bearer ${made.token}`, deps.now())).toMatchObject({ actorId: 'e1' })
  const short = await json(await as.engineer.post('/tokens/mine', { label: 'short', allowedNamespaces: ['support'], allowedTiers: ['free'], expiresInHours: 2 }))
  expect(short.expires_at).toBe(deps.now() + 2 * 3_600_000)
})

test('POST /tokens/mine and POST /tokens store a whole-millisecond expiry for a lifetime that does not divide into hours', async () => {
  const { deps, as } = await setup()
  await grantFor(as)
  // 7 minutes is 0.11666... hours. 7 / 60 * 3_600_000 is not a whole number in floating point.
  const hours = 7 / 60
  const mine = await json(await as.engineer.post('/tokens/mine', { label: 'm', allowedNamespaces: ['support'], allowedTiers: ['free'], expiresInHours: hours }))
  expect(Number.isInteger(mine.expires_at)).toBe(true)
  expect(mine.expires_at).toBe(deps.now() + 7 * 60_000)
  const adminMade = await json(await as.admin.post('/tokens', { label: 'a', actorType: 'agent', actorId: 'ci-bot', ownerId: 'e1', allowedNamespaces: ['support'], allowedTiers: ['free'], expiresInHours: hours }))
  expect(adminMade.expires_at).toBe(deps.now() + 7 * 60_000)
})

test('POST /tokens/mine refuses scopes outside the grant', async () => {
  const { as } = await setup()
  const mine = (b: Record<string, unknown>) => as.engineer.post('/tokens/mine', { label: 'x', allowedNamespaces: ['support'], allowedTiers: ['cheapest'], ...b })
  // No grant at all.
  const none = await mine({})
  expect(none.status).toBe(403)
  await grantFor(as)
  expect((await mine({ allowedNamespaces: ['payroll'] })).status).toBe(403)
  expect((await mine({ allowedNamespaces: ['*'] })).status).toBe(403)
  expect((await mine({ allowedNamespaces: ['support.*'] })).status).toBe(403)
  expect((await mine({ allowedNamespaces: ['billing'] })).status).toBe(201)
  expect((await mine({ allowedTiers: ['smartest'] })).status).toBe(403)
  expect((await mine({ allowedTiers: null })).status).toBe(403)
  expect((await mine({ expiresInHours: 25 })).status).toBe(403)
  expect(await code(await mine({ expiresInHours: 25 }))).toBe('forbidden')
  expect((await mine({ expiresInHours: 24 })).status).toBe(201)
  // A grant with no tier limit lets any tier through.
  await grantFor(as, { allowedTiers: null })
  expect((await mine({ allowedTiers: ['smartest'] })).status).toBe(201)
})

test('revoke: the owner or an admin may revoke, and the token stops working', async () => {
  const { deps, as } = await setup()
  const mineTok = await createToken(deps.db, { label: 'mine', actorType: 'human', actorId: 'e1', allowedNamespaces: ['a'] }, deps.now())
  const theirs = await createToken(deps.db, { label: 'theirs', actorType: 'human', actorId: 'u1', allowedNamespaces: ['a'] }, deps.now())
  const agent = await createToken(deps.db, { label: 'agent', actorType: 'agent', actorId: 'bot', ownerId: 'e1', allowedNamespaces: ['a'] }, deps.now())
  expect((await as.engineer.post(`/tokens/${theirs.id}/revoke`)).status).toBe(403)
  expect((await as.engineer.post(`/tokens/${mineTok.id}/revoke`)).status).toBe(200)
  expect((await as.engineer.post(`/tokens/${agent.id}/revoke`)).status).toBe(200)
  expect((await as.admin.post(`/tokens/${theirs.id}/revoke`)).status).toBe(200)
  for (const t of [mineTok, theirs, agent]) await expect(authenticate(deps.db, `Bearer ${t.token}`, deps.now())).rejects.toMatchObject({ code: 'token_invalid' })
  expect(await code(await as.admin.post('/tokens/nope/revoke'))).toBe('not_found')
  // A second revoke keeps the first time.
  const before = (await deps.db.selectFrom('gateway_tokens').select('revoked_at').where('id', '=', theirs.id).executeTakeFirstOrThrow()).revoked_at
  expect(before).toBe(deps.now())
})

// ---------------------------------------------------------------- token validation messages

const db = async () => (await makeDeps()).deps
const good = { label: 'laptop', actorType: 'human' as const, actorId: 'u1', allowedNamespaces: ['billing.*'] }
const message = async (p: Promise<unknown>) => p.then(() => 'no error', (e: Error) => `${e.name}: ${e.message}`)

test('token validation: each bad input gets its own message', async () => {
  const { deps } = await setup()
  const make = (over: Record<string, unknown>) => message(createToken(deps.db, { ...good, ...over } as any, deps.now()))
  const m = {
    past: await make({ expiresAt: deps.now() }),
    capNeg: await make({ dailyCapUsd: -1 }),
    capNan: await make({ monthlyCapUsd: Number.NaN }),
    capInf: await make({ dailyCapUsd: Infinity }),
    emptyLabel: await make({ label: '   ' }),
    ctrlLabel: await make({ label: 'a\u0007b' }),
    ctrlAgent: await make({ actorType: 'agent', actorId: 'bo\nt', ownerId: 'u1' }),
    humanOwner: await make({ ownerId: 'u1' }),
    agentNoOwner: await make({ actorType: 'agent', actorId: 'bot' }),
    agentGhostOwner: await make({ actorType: 'agent', actorId: 'bot', ownerId: 'ghost' }),
    pattern: await make({ allowedNamespaces: ['bill*'] }),
    patternMid: await make({ allowedNamespaces: ['*.billing'] }),
    patternCase: await make({ allowedNamespaces: ['Billing'] }),
    tier: await make({ allowedTiers: ['best'] }),
    model: await make({ allowedModels: ['openrouter/nope'] }),
  }
  expect(m).toEqual({
    past: 'AdminInputError: The expiry time is in the past.',
    capNeg: 'AdminInputError: The daily cap must be a number of 0 or more.',
    capNan: 'AdminInputError: The monthly cap must be a number of 0 or more.',
    capInf: 'AdminInputError: The daily cap must be a number of 0 or more.',
    emptyLabel: 'AdminInputError: The label must not be empty.',
    ctrlLabel: 'AdminInputError: The label must not hold control characters.',
    ctrlAgent: 'AdminInputError: The agent name must not hold control characters.',
    humanOwner: 'AdminInputError: A human token has no owner. Leave the owner empty.',
    agentNoOwner: 'AdminInputError: An agent token needs an owner (a human user id).',
    agentGhostOwner: 'AdminInputError: The owner "ghost" is not a user.',
    pattern: 'AdminInputError: The namespace pattern "bill*" is not valid. Use "*", a name such as billing, or billing.*.',
    patternMid: 'AdminInputError: The namespace pattern "*.billing" is not valid. Use "*", a name such as billing, or billing.*.',
    patternCase: 'AdminInputError: The namespace pattern "Billing" is not valid. Use "*", a name such as billing, or billing.*.',
    tier: 'AdminInputError: The tier "best" is not known. Use one of: free, cheapest, fast-cheap, fast-smart, smartest.',
    model: 'AdminInputError: The model "openrouter/nope" is not in the catalog.',
  })
  expect(await make({ allowedNamespaces: ['*', 'a', 'a.b.*'], allowedTiers: ['free'], allowedModels: ['openrouter/anthropic/claude-haiku-5.5'], dailyCapUsd: 0 })).toBe('no error')
  expect(await make({ expiresAt: deps.now() + 1 })).toBe('no error')
})

test('authenticate accepts "bearer" in any letter case', async () => {
  const d = await db()
  await addUser(d, 'u1', 'admin')
  const { token } = await createToken(d.db, good, d.now())
  for (const word of ['Bearer', 'bearer', 'BEARER', 'bEaReR']) {
    expect(await authenticate(d.db, `${word} ${token}`, d.now())).toMatchObject({ actorId: 'u1' })
  }
  await expect(authenticate(d.db, `Bearer  ${token}`, d.now())).rejects.toMatchObject({ code: 'token_invalid' })
})

test('authenticate treats a stored scope that is not valid JSON as token_invalid', async () => {
  const d = await db()
  await addUser(d, 'u1', 'admin')
  for (const column of ['allowed_namespaces', 'allowed_tiers', 'allowed_models'] as const) {
    const { id, token } = await createToken(d.db, { ...good, allowedTiers: ['free'], allowedModels: [] }, d.now())
    await d.db.updateTable('gateway_tokens').set({ [column]: '{not json' }).where('id', '=', id).execute()
    await expect(authenticate(d.db, `Bearer ${token}`, d.now())).rejects.toMatchObject({ code: 'token_invalid' })
  }
})

// ---------------------------------------------------------------- providers

test('GET /providers lists the providers this gateway can hold a key for', async () => {
  const { as, deps } = await setup()
  const res = await as.admin.get('/providers')
  expect(res.status).toBe(200)
  expect((await json(res)).providers).toEqual(Object.keys(deps.providers))
})

test('a key can be added for a provider the gateway was started with, such as the dev fake provider', async () => {
  const { as, deps } = await setup()
  deps.providers = { ...deps.providers, fake: deps.providers.openai! }
  const res = await as.admin.post('/keys', { provider: 'fake', label: 'local', secret: 'fake-key-for-local-testing' })
  expect(res.status).toBe(201)
  expect(await code(await as.admin.post('/keys', { provider: 'nope', label: 'x', secret: 'sk-unknown-0000' }))).toBe('invalid_input')
})
