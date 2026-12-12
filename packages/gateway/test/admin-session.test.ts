import { afterEach, expect, test, vi } from 'vitest'
import { SESSION_TTL_MS } from '../src/admin/session'
import { ensureSetupCode, ensureSetupCodeIfNoneLive, MAX_CODES_PER_HOUR, SIGNIN_CODE_TTL_MS } from '../src/admin/signin'
import { runJobs } from '../src/jobs'
import { addUser, client, codeIn, mailbox, signedIn } from './admin-helpers'
import { makeDeps, seed } from './helpers'

afterEach(() => { vi.restoreAllMocks() })

const PW = 'correct horse battery'

const setup = async () => {
  const ctx = await makeDeps()
  await seed(ctx.deps)
  const mail = { sent: mailbox(ctx.deps) }
  return { ...ctx, mail }
}

test('state when nobody is signed in', async () => {
  const { deps } = await setup()
  const body = await (await client(deps).get('/state')).json()
  expect(body).toEqual({ needsSetup: false, setupNeedsCode: false, signedIn: false, signIn: { email: true, password: true, emailDelivery: true, oidc: [] } })
})

test('email sign-in: one email with a code, the code gives a session, and the cookie has the right flags', async () => {
  const { deps, mail } = await setup()
  const c = client(deps)
  expect(await (await c.post('/signin/email', { email: 'Ada@Example.com ' .trim() })).json()).toEqual({ ok: true })
  expect(mail.sent).toHaveLength(1)
  expect(mail.sent[0]).toMatchObject({ from: 'gateway@example.com', to: ['ada@example.com'] })
  const res = await c.post('/signin/code', { email: 'ada@example.com', code: codeIn(mail.sent[0]!.text) })
  expect(res.status).toBe(200)
  const cookie = res.headers.get('set-cookie')!
  expect(cookie).toMatch(/^gw_session=[A-Za-z0-9_-]{43};/)
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain('SameSite=Lax')
  expect(cookie).toContain('Path=/admin')
  expect(cookie).toContain('Secure')
  expect(cookie).toContain(`Max-Age=${SESSION_TTL_MS / 1000}`)
  const state = await (await c.get('/state')).json() as any
  expect(state).toMatchObject({ signedIn: true, user: { id: 'u1', email: 'ada@example.com', name: 'Ada', role: 'admin' } })
  // Only the hash of the session value is stored.
  const rows = await deps.db.selectFrom('sessions').selectAll().execute()
  expect(rows).toHaveLength(1)
  expect(cookie).not.toContain(rows[0]!.id_hash)
  expect(rows[0]!.id_hash).toMatch(/^[0-9a-f]{64}$/)
})

test('the cookie is not Secure when the gateway is served over http', async () => {
  const { deps, mail } = await setup()
  deps.serverUrl = 'http://localhost:8787'
  const c = client(deps)
  await c.post('/signin/email', { email: 'ada@example.com' })
  const res = await c.post('/signin/code', { email: 'ada@example.com', code: codeIn(mail.sent[0]!.text) })
  expect(res.headers.get('set-cookie')).not.toContain('Secure')
})

test('an unknown email and a disabled user get the same answer and no email', async () => {
  const { deps, mail } = await setup()
  await addUser(deps, 'gone', 'viewer')
  await deps.db.updateTable('users').set({ disabled_at: 1 }).where('id', '=', 'gone').execute()
  for (const email of ['nobody@example.com', 'gone@example.com']) {
    const res = await client(deps).post('/signin/email', { email })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  }
  expect(mail.sent).toEqual([])
  expect(await deps.db.selectFrom('login_codes').selectAll().execute()).toEqual([])
})

test('a wrong code answers 403 and its fix text mentions wait, and five wrong tries lock for 10 minutes', async () => {
  const { deps, mail, advance } = await setup()
  await client(deps).post('/signin/email', { email: 'ada@example.com' })
  for (let i = 0; i < 5; i++) await client(deps).post('/signin/code', { email: 'ada@example.com', code: 'AAAA-AAAA' })
  const locked = await client(deps).post('/signin/code', { email: 'ada@example.com', code: codeIn(mail.sent[0]!.text) })
  expect(locked.status).toBe(403)
  expect((await locked.json() as any).error.fix).toContain('wait 10 minutes')
  advance(SIGNIN_CODE_TTL_MS + 1)
  await client(deps).post('/signin/email', { email: 'ada@example.com' })
  expect((await client(deps).post('/signin/code', { email: 'ada@example.com', code: codeIn(mail.sent[1]!.text) })).status).toBe(200)
})

test('a code works once, a wrong code fails, and an expired code fails', async () => {
  const { deps, mail, advance } = await setup()
  const c = client(deps)
  await c.post('/signin/email', { email: 'ada@example.com' })
  const code = codeIn(mail.sent[0]!.text)
  expect((await client(deps).post('/signin/code', { email: 'ada@example.com', code: 'AAAA-AAAA' })).status).toBe(403)
  expect((await client(deps).post('/signin/code', { email: 'ada@example.com', code })).status).toBe(200)
  expect((await client(deps).post('/signin/code', { email: 'ada@example.com', code })).status).toBe(403)
  await c.post('/signin/email', { email: 'ada@example.com' })
  advance(SIGNIN_CODE_TTL_MS + 1)
  expect((await client(deps).post('/signin/code', { email: 'ada@example.com', code: codeIn(mail.sent[1]!.text) })).status).toBe(403)
})

test('a code for one email does not work for another', async () => {
  const { deps, mail } = await setup()
  await addUser(deps, 'bob', 'viewer')
  await client(deps).post('/signin/email', { email: 'ada@example.com' })
  expect((await client(deps).post('/signin/code', { email: 'bob@example.com', code: codeIn(mail.sent[0]!.text) })).status).toBe(403)
})

test('at most 5 codes per email per hour', async () => {
  const { deps, mail, advance } = await setup()
  for (let i = 0; i < MAX_CODES_PER_HOUR + 3; i++) await client(deps).post('/signin/email', { email: 'ada@example.com' })
  expect(mail.sent).toHaveLength(MAX_CODES_PER_HOUR)
  advance(60 * 60 * 1000 + 1)
  await client(deps).post('/signin/email', { email: 'ada@example.com' })
  expect(mail.sent).toHaveLength(MAX_CODES_PER_HOUR + 1)
})

test('five wrong codes lock the email: the right code then fails until the tries are old', async () => {
  const { deps, mail, advance } = await setup()
  await client(deps).post('/signin/email', { email: 'ada@example.com' })
  for (let i = 0; i < 5; i++) expect((await client(deps).post('/signin/code', { email: 'ada@example.com', code: 'BBBB-BBBB' })).status).toBe(403)
  expect((await client(deps).post('/signin/code', { email: 'ada@example.com', code: codeIn(mail.sent[0]!.text) })).status).toBe(403)
  advance(SIGNIN_CODE_TTL_MS + 1)
  await client(deps).post('/signin/email', { email: 'ada@example.com' })
  expect((await client(deps).post('/signin/code', { email: 'ada@example.com', code: codeIn(mail.sent[1]!.text) })).status).toBe(200)
})

test('with no email set up, the code is printed to the server log', async () => {
  const ctx = await makeDeps()
  await seed(ctx.deps)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await client(ctx.deps).post('/signin/email', { email: 'ada@example.com' })
  expect(log).toHaveBeenCalledTimes(1)
  const code = /: ([A-Z0-9]{4}-[A-Z0-9]{4}) /.exec(String(log.mock.calls[0]![0]))![1]!
  expect((await client(ctx.deps).post('/signin/code', { email: 'ada@example.com', code })).status).toBe(200)
})

test('a route guard: no cookie, a bad cookie, an expired session, a disabled user', async () => {
  const { deps, advance } = await setup()
  const none = await client(deps).get('/me')
  expect(none.status).toBe(401)
  expect((await none.json() as any).error.code).toBe('not_signed_in')
  const bad = client(deps)
  bad.setCookie('gw_session=not-a-real-session')
  expect((await bad.get('/me')).status).toBe(401)
  const c = await signedIn(deps)
  expect((await c.get('/me')).status).toBe(200)
  await deps.db.updateTable('users').set({ disabled_at: deps.now() }).where('id', '=', 'u1').execute()
  expect((await c.get('/me')).status).toBe(401)
  await deps.db.updateTable('users').set({ disabled_at: null }).where('id', '=', 'u1').execute()
  advance(SESSION_TTL_MS)
  expect((await c.get('/me')).status).toBe(401)
})

test('roles: a viewer is refused on an admin route, an engineer passes an engineer route, an admin passes both', async () => {
  const { deps } = await setup()
  await addUser(deps, 'vic', 'viewer')
  await addUser(deps, 'eve', 'engineer')
  const viewer = await signedIn(deps, 'vic@example.com')
  const res = await viewer.get('/test/admin-only')
  expect(res.status).toBe(403)
  expect((await res.json() as any).error.code).toBe('forbidden')
  expect((await viewer.get('/test/engineer')).status).toBe(403)
  const engineer = await signedIn(deps, 'eve@example.com')
  expect((await engineer.get('/test/engineer')).status).toBe(200)
  expect((await engineer.get('/test/admin-only')).status).toBe(403)
  const admin = await signedIn(deps)
  expect(await (await admin.get('/test/admin-only')).json()).toEqual({ ok: true, id: 'u1' })
})

test('writes need the CSRF header and the right Origin; reads need neither', async () => {
  const { deps } = await setup()
  const noHeader = await client(deps, { csrf: false }).post('/signin/email', { email: 'ada@example.com' })
  expect(noHeader.status).toBe(403)
  expect((await noHeader.json() as any).error.code).toBe('csrf')
  expect((await client(deps, { origin: 'https://evil.example' }).post('/signin/email', { email: 'ada@example.com' })).status).toBe(403)
  expect((await client(deps, { origin: 'https://gw.example.com' }).post('/signin/email', { email: 'ada@example.com' })).status).toBe(200)
  expect((await client(deps, { csrf: false, origin: 'https://evil.example' }).get('/state')).status).toBe(200)
})

test('signout deletes the session', async () => {
  const { deps } = await setup()
  const c = await signedIn(deps)
  const old = c.cookie()
  expect((await c.post('/signout')).status).toBe(200)
  expect(await deps.db.selectFrom('sessions').selectAll().execute()).toEqual([])
  c.setCookie(old)
  expect((await c.get('/me')).status).toBe(401)
})

test('/me returns the user and the grant', async () => {
  const { deps } = await setup()
  const c = await signedIn(deps)
  expect(await (await c.get('/me')).json()).toEqual({ user: { id: 'u1', email: 'ada@example.com', name: 'Ada', role: 'admin' }, grant: null, admins: [{ name: 'Ada', email: 'ada@example.com' }] })
  await deps.db.insertInto('user_grants').values({ user_id: 'u1', allowed_namespaces: '["billing.*"]', allowed_tiers: '["cheapest"]', max_ttl_hours: 8, updated_at: 1 }).execute()
  expect((await (await c.get('/me')).json() as any).grant).toEqual({ allowedNamespaces: ['billing.*'], allowedTiers: ['cheapest'], maxTtlHours: 8 })
})

test('the /me response lists active admins but not disabled ones', async () => {
  const { deps } = await setup()
  await addUser(deps, 'vic', 'viewer')
  await signedIn(deps, 'vic@example.com')
  await addUser(deps, 'carl', 'admin')
  await addUser(deps, 'dan', 'admin')
  await deps.db.updateTable('users').set({ disabled_at: 1 }).where('id', '=', 'dan').execute()
  const viewer = await signedIn(deps, 'vic@example.com')
  const body = await (await viewer.get('/me')).json() as any
  expect(body.admins).toHaveLength(2)
  expect(body.admins[0]).toEqual({ name: 'Ada', email: 'ada@example.com' })
  expect(body.admins[1]).toEqual({ name: 'carl', email: 'carl@example.com' })
})

test('bad bodies are refused: unknown field, wrong type, not JSON', async () => {
  const { deps } = await setup()
  for (const body of [{ email: 'ada@example.com', extra: 1 }, { email: 5 }, { email: 'not-an-email' }]) {
    const res = await client(deps).post('/signin/email', body)
    expect(res.status).toBe(400)
    expect((await res.json() as any).error.code).toBe('invalid_input')
  }
})

test('an unknown admin path is a JSON 404', async () => {
  const { deps } = await setup()
  const res = await client(deps).get('/nope')
  expect(res.status).toBe(404)
  expect((await res.json() as any).error.code).toBe('not_found')
})

test('no response and no stored row holds a session value or a code', async () => {
  const { deps, mail } = await setup()
  const c = client(deps)
  const r1 = await c.post('/signin/email', { email: 'ada@example.com' })
  const code = codeIn(mail.sent[0]!.text).replace('-', '')
  const r2 = await c.post('/signin/code', { email: 'ada@example.com', code })
  const value = c.cookie().split('=')[1]!
  const bodies = (await r1.text()) + (await r2.text()) + (await (await c.get('/state')).text()) + (await (await c.get('/me')).text())
  expect(bodies).not.toContain(value)
  expect(bodies).not.toContain(code)
  const stored = JSON.stringify(await deps.db.selectFrom('sessions').selectAll().execute()) + JSON.stringify(await deps.db.selectFrom('login_codes').selectAll().execute())
  expect(stored).not.toContain(value)
  expect(stored).not.toContain(code)
})

test('the daily job deletes expired sessions and codes and keeps live ones', async () => {
  const { deps, advance } = await setup()
  await signedIn(deps)
  advance(SESSION_TTL_MS + 1)
  await signedIn(deps)
  const jobDeps = { ...deps, emailFrom: deps.emailFrom }
  await runJobs(jobDeps, ['retention'])
  expect(await deps.db.selectFrom('sessions').selectAll().execute()).toHaveLength(1)
  const codes = await deps.db.selectFrom('login_codes').selectAll().execute()
  expect(codes.every((r) => r.expires_at >= deps.now())).toBe(true)
})

test('setup: state, a wrong code, the right code once, then closed', async () => {
  const ctx = await makeDeps()
  const { deps } = ctx
  const code = await ensureSetupCode(deps)
  expect(code).toMatch(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/)
  expect((await (await client(deps).get('/state')).json() as any).needsSetup).toBe(true)
  const wrong = await client(deps).post('/setup', { code: 'AAAA-AAAA', email: 'root@example.com', name: 'Root', password: PW })
  expect(wrong.status).toBe(403)
  expect(await deps.db.selectFrom('users').selectAll().execute()).toEqual([])
  const c = client(deps)
  const ok = await c.post('/setup', { code: code!.toLowerCase(), email: 'Root@Example.com', name: 'Root', password: PW })
  expect(ok.status).toBe(200)
  expect((await ok.json() as any).user).toMatchObject({ email: 'root@example.com', name: 'Root', role: 'admin' })
  expect(await (await c.get('/me')).json()).toMatchObject({ user: { email: 'root@example.com', role: 'admin' } })
  const again = await client(deps).post('/setup', { code: code!, email: 'x@example.com', name: 'X', password: PW })
  expect(again.status).toBe(409)
  expect((await again.json() as any).error.code).toBe('setup_done')
  expect(await ensureSetupCode(deps)).toBeNull()
  expect(await deps.db.selectFrom('users').selectAll().execute()).toHaveLength(1)
})

test('setup: a new code replaces the old one, and an expired code fails', async () => {
  const { deps, advance } = await makeDeps()
  const first = await ensureSetupCode(deps)
  const second = await ensureSetupCode(deps)
  expect((await client(deps).post('/setup', { code: first!, email: 'a@example.com', name: 'A', password: PW })).status).toBe(403)
  advance(24 * 60 * 60 * 1000 + 1)
  expect((await client(deps).post('/setup', { code: second!, email: 'a@example.com', name: 'A', password: PW })).status).toBe(403)
  expect(await deps.db.selectFrom('login_codes').select('code_hash').where('purpose', '=', 'setup').execute()).toHaveLength(1)
})

test('the setup code is dead after 10 wrong tries', async () => {
  const { deps } = await makeDeps()
  const code = await ensureSetupCode(deps)
  for (let i = 0; i < 10; i++) expect((await client(deps).post('/setup', { code: 'AAAA-AAAA', email: 'a@example.com', name: 'A', password: PW })).status).toBe(403)
  expect((await client(deps).post('/setup', { code: code!, email: 'a@example.com', name: 'A', password: PW })).status).toBe(403)
  expect(await deps.db.selectFrom('users').selectAll().execute()).toEqual([])
  // A restart makes a new code and clears the count.
  const fresh = await ensureSetupCode(deps)
  expect((await client(deps).post('/setup', { code: fresh!, email: 'a@example.com', name: 'A', password: PW })).status).toBe(200)
})

test('wrong codes for an unknown email add no rows', async () => {
  const { deps } = await setup()
  for (let i = 0; i < 3; i++) expect((await client(deps).post('/signin/code', { email: 'nobody@example.com', code: 'AAAA-AAAA' })).status).toBe(403)
  expect(await deps.db.selectFrom('login_codes').selectAll().execute()).toEqual([])
})

test('the sign-in answer does not wait for the email to be sent', async () => {
  const { deps, settle } = await setup()
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  let sent = 0
  deps.email = { name: 'slow', send: async () => { await gate; sent++ } }
  const res = await client(deps).post('/signin/email', { email: 'ada@example.com' })
  expect(res.status).toBe(200)
  expect(sent).toBe(0)
  release()
  await settle()
  expect(sent).toBe(1)
})

test('turning a user off or changing their role ends their sessions', async () => {
  const { deps } = await setup()
  await addUser(deps, 'eve', 'engineer')
  await addUser(deps, 'vic', 'viewer')
  const admin = await signedIn(deps)
  const eve = await signedIn(deps, 'eve@example.com')
  const vic = await signedIn(deps, 'vic@example.com')
  expect((await admin.patch('/users/eve', { disabled: true })).status).toBe(200)
  expect((await admin.patch('/users/eve', { disabled: false })).status).toBe(200)
  expect((await eve.get('/me')).status).toBe(401)
  expect((await admin.patch('/users/vic', { role: 'engineer' })).status).toBe(200)
  expect((await vic.get('/me')).status).toBe(401)
  // A name change keeps the session.
  expect((await admin.patch('/users/u1', { name: 'Ada L' })).status).toBe(200)
  expect((await admin.get('/me')).status).toBe(200)
})

test('two admins who demote each other at the same moment: exactly one request wins', async () => {
  const { deps } = await setup()
  await addUser(deps, 'bea', 'admin')
  const a = await signedIn(deps)
  const b = await signedIn(deps, 'bea@example.com')
  const [r1, r2] = await Promise.all([a.patch('/users/bea', { role: 'viewer' }), b.patch('/users/u1', { role: 'viewer' })])
  expect([r1.status, r2.status].sort()).not.toEqual([200, 200])
  const admins = await deps.db.selectFrom('users').select('id').where('role', '=', 'admin').where('disabled_at', 'is', null).execute()
  expect(admins.length).toBeGreaterThanOrEqual(1)
})

test('an entry that starts often leaves a live setup code alone', async () => {
  const { deps, advance } = await makeDeps()
  const first = await ensureSetupCodeIfNoneLive(deps)
  expect(first).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
  expect(await ensureSetupCodeIfNoneLive(deps)).toBeNull()
  expect((await client(deps).post('/setup', { code: first!, email: 'a@example.com', name: 'A', password: PW })).status).toBe(200)
  // After setup there is nothing to make. With a dead code and no user, a new one is made.
  const other = await makeDeps()
  const code = await ensureSetupCodeIfNoneLive(other.deps)
  other.advance(24 * 60 * 60 * 1000 + 1)
  expect(await ensureSetupCodeIfNoneLive(other.deps)).not.toBeNull()
  expect(code).not.toBeNull()
  void advance
})

test('with no email set up, the log says why no code came, and the caller gets the same answer', async () => {
  const { deps } = await makeDeps()
  await seed(deps)
  const logs: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
  expect(await (await client(deps).post('/signin/email', { email: 'nobody@example.com' })).json()).toEqual({ ok: true })
  expect(logs.at(-1)).toContain('none for nobody@example.com, because no active account has that email')
  for (let i = 0; i < MAX_CODES_PER_HOUR; i++) await client(deps).post('/signin/email', { email: 'ada@example.com' })
  expect(logs.filter((l) => l.startsWith('AI Gateway sign-in code for ada@example.com'))).toHaveLength(MAX_CODES_PER_HOUR)
  expect(await (await client(deps).post('/signin/email', { email: 'ada@example.com' })).json()).toEqual({ ok: true })
  expect(logs.at(-1)).toContain(`because ${MAX_CODES_PER_HOUR} codes were already sent in the last hour`)
})
