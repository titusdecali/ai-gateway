import { afterEach, expect, test, vi } from 'vitest'
import { hashPassword, verifyPassword } from '../src/admin/password'
import { ensureSetupCode } from '../src/admin/signin'
import { ensureInstance, OPEN_CLAIM_WINDOW_MS } from '../src/instance'
import { client } from './admin-helpers'
import { makeDeps } from './helpers'

afterEach(() => { vi.restoreAllMocks() })

const PW = 'correct horse battery'
const owner = { email: 'Owner@Example.com', name: 'Owner', password: PW }

test('in the first hour after the first start, the gateway is claimed with no code', async () => {
  const { deps } = await makeDeps()
  await ensureInstance(deps.db, deps.now())
  const state = await (await client(deps).get('/state')).json() as any
  expect(state).toMatchObject({ needsSetup: true, setupNeedsCode: false, signIn: { password: true } })
  const c = client(deps)
  const res = await c.post('/setup', owner)
  expect(res.status).toBe(200)
  expect(await (await c.get('/me')).json()).toMatchObject({ user: { email: 'owner@example.com', role: 'admin' } })
  // A second claim is refused.
  const again = await client(deps).post('/setup', { ...owner, email: 'other@example.com' })
  expect(again.status).toBe(409)
  expect(await deps.db.selectFrom('users').selectAll().execute()).toHaveLength(1)
})

test('after the first hour, a claim with no code is refused; the setup code still works', async () => {
  const { deps, advance } = await makeDeps()
  await ensureInstance(deps.db, deps.now())
  advance(OPEN_CLAIM_WINDOW_MS + 1)
  expect((await (await client(deps).get('/state')).json() as any).setupNeedsCode).toBe(true)
  const res = await client(deps).post('/setup', owner)
  expect(res.status).toBe(403)
  expect((await res.json() as any).error.message).toContain('more than an hour ago')
  const code = await ensureSetupCode(deps)
  expect((await client(deps).post('/setup', { ...owner, code: code! })).status).toBe(200)
})

test('a gateway with no instance row needs the code', async () => {
  const { deps } = await makeDeps()
  expect((await (await client(deps).get('/state')).json() as any).setupNeedsCode).toBe(true)
  expect((await client(deps).post('/setup', owner)).status).toBe(403)
})

test('a later start keeps the first start time', async () => {
  const { deps, advance } = await makeDeps()
  const first = await ensureInstance(deps.db, deps.now())
  advance(OPEN_CLAIM_WINDOW_MS * 2)
  expect((await ensureInstance(deps.db, deps.now())).createdAt).toBe(first.createdAt)
})

test('two servers that make the key at once end up with the same key', async () => {
  const { deps } = await makeDeps()
  const [a, b] = await Promise.all([ensureInstance(deps.db, deps.now(), { makeMasterKey: true }), ensureInstance(deps.db, deps.now(), { makeMasterKey: true })])
  expect(a.masterKey).not.toBeNull()
  const stored = await deps.db.selectFrom('instance').select('master_key').executeTakeFirstOrThrow()
  expect([a.masterKey, b.masterKey].every((k) => k === stored.master_key)).toBe(true)
})

test('setup refuses a short password and stores only a hash', async () => {
  const { deps } = await makeDeps()
  await ensureInstance(deps.db, deps.now())
  const short = await client(deps).post('/setup', { ...owner, password: 'short' })
  expect(short.status).toBe(400)
  expect((await client(deps).post('/setup', owner)).status).toBe(200)
  const row = await deps.db.selectFrom('users').select('password_hash').executeTakeFirstOrThrow()
  expect(row.password_hash).toMatch(/^pbkdf2\$100000\$/)
  expect(row.password_hash).not.toContain(PW)
})

test('password sign-in: right password gives a session, wrong and unknown get the same answer', async () => {
  const { deps } = await makeDeps()
  await ensureInstance(deps.db, deps.now())
  await client(deps).post('/setup', owner)
  const c = client(deps)
  const ok = await c.post('/signin/password', { email: 'owner@example.com', password: PW })
  expect(ok.status).toBe(200)
  expect(ok.headers.get('set-cookie')).toMatch(/^gw_session=/)
  const state = await (await c.get('/state')).json() as any
  expect(state).toMatchObject({ signedIn: true, user: { email: 'owner@example.com' } })
  expect(JSON.stringify(state)).not.toContain('pbkdf2')
  const wrong = await client(deps).post('/signin/password', { email: 'owner@example.com', password: 'not the password' })
  const unknown = await client(deps).post('/signin/password', { email: 'nobody@example.com', password: PW })
  expect([wrong.status, unknown.status]).toEqual([403, 403])
  expect((await wrong.json() as any).error).toEqual((await unknown.json() as any).error)
})

test('five wrong passwords lock the email for 10 minutes', async () => {
  const { deps, advance } = await makeDeps()
  await ensureInstance(deps.db, deps.now())
  await client(deps).post('/setup', owner)
  for (let i = 0; i < 5; i++) expect((await client(deps).post('/signin/password', { email: 'owner@example.com', password: 'wrong password' })).status).toBe(403)
  expect((await client(deps).post('/signin/password', { email: 'owner@example.com', password: PW })).status).toBe(403)
  advance(10 * 60 * 1000 + 1)
  expect((await client(deps).post('/signin/password', { email: 'owner@example.com', password: PW })).status).toBe(200)
})

test('a user with no password and a turned-off user cannot sign in with a password', async () => {
  const { deps } = await makeDeps()
  await ensureInstance(deps.db, deps.now())
  await client(deps).post('/setup', owner)
  await deps.db.insertInto('users').values({ id: 'np', email: 'np@example.com', name: 'NP', role: 'viewer', created_at: 1, disabled_at: null, password_hash: null }).execute()
  expect((await client(deps).post('/signin/password', { email: 'np@example.com', password: PW })).status).toBe(403)
  await deps.db.updateTable('users').set({ disabled_at: 1 }).where('email', '=', 'owner@example.com').execute()
  expect((await client(deps).post('/signin/password', { email: 'owner@example.com', password: PW })).status).toBe(403)
})

test('verifyPassword refuses broken and foreign hashes', async () => {
  const good = await hashPassword(PW)
  expect(await verifyPassword(PW, good)).toBe(true)
  expect(await verifyPassword(PW, null)).toBe(false)
  expect(await verifyPassword(PW, 'bcrypt$whatever')).toBe(false)
  expect(await verifyPassword(PW, 'pbkdf2$999999999$AAAA$AAAA')).toBe(false)
  expect(await verifyPassword(PW, 'pbkdf2$100000$!!!$###')).toBe(false)
})

test('model access "all" turns on every priced model and new ones; "choose" stops new ones', async () => {
  const { signedIn } = await import('./admin-helpers')
  const { seed } = await import('./helpers')
  const { deps } = await makeDeps()
  await seed(deps)
  const admin = await signedIn(deps)
  const row = (id: string, price_source: 'provider' | 'none') => ({
    id: `openrouter/${id}`, provider: 'openrouter', provider_model_id: id, context_window: 1000, input_price: 1, output_price: 2, cached_input_price: null,
    modalities: '["text"]', is_free: 0, first_seen: 1, status: 'pending' as const, quality: 50, speed: 50, quality_source: 'estimated', speed_source: 'estimated', price_source,
  })
  await deps.db.deleteFrom('catalog_models').execute()
  await deps.db.insertInto('catalog_models').values([row('a', 'provider'), row('b', 'provider'), row('nop', 'none')] as any).execute()
  const all = await admin.put('/models/access', { provider: 'openrouter', mode: 'all' })
  expect(await all.json()).toEqual({ ok: true, turnedOn: 2 })
  const statuses = await deps.db.selectFrom('catalog_models').select(['id', 'status']).orderBy('id').execute()
  expect(statuses.map((s) => s.status)).toEqual(['active', 'active', 'pending'])
  expect((await (await admin.get('/sync')).json() as any).autoApprove).toEqual({ openrouter: true })
  await admin.put('/models/access', { provider: 'openrouter', mode: 'choose' })
  expect((await (await admin.get('/sync')).json() as any).autoApprove).toEqual({})
  // Models already on stay on.
  expect((await deps.db.selectFrom('catalog_models').select('status').where('id', '=', 'openrouter/a').executeTakeFirstOrThrow()).status).toBe('active')
})
