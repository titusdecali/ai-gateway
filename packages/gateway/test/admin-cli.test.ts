import { expect, test } from 'vitest'
import { createApp } from '../src/app'
import { CLI_LOGIN_TTL_MS, MAX_CLI_LOGINS_PER_MINUTE } from '../src/admin/cli-login'
import { MAX_LOCAL_ROWS } from '../src/admin/local-usage'
import { SESSION_TTL_MS } from '../src/admin/session'
import { measure } from '../src/spend'
import type { Deps } from '../src/pipeline'
import { addUser, client, mailbox, signedIn } from './admin-helpers'
import { makeDeps, seed } from './helpers'

const setup = async () => {
  const ctx = await makeDeps()
  await seed(ctx.deps)
  mailbox(ctx.deps)
  return ctx
}

/** A caller that sends a session in the Authorization header, with no cookie and no CSRF header. */
function bearer(deps: Deps, session: string | null, extra: Record<string, string> = {}) {
  const app = createApp(deps)
  const send = (method: string, path: string, body?: unknown) => app.request(`/admin/api${path}`, {
    method,
    headers: { ...(session ? { authorization: `Bearer ${session}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { get: (p: string) => send('GET', p), post: (p: string, b?: unknown) => send('POST', p, b ?? {}) }
}

const start = async (deps: Deps) => (await (await client(deps).post('/cli/login')).json()) as { deviceCode: string; userCode: string; verifyUrl: string; intervalSeconds: number; expiresInSeconds: number }
const poll = async (deps: Deps, deviceCode: string) => (await (await client(deps).post('/cli/login/poll', { deviceCode })).json()) as any

/** Runs the whole flow for a signed-in browser and returns the CLI's session. */
async function login(deps: Deps, browser: Awaited<ReturnType<typeof signedIn>>) {
  const s = await start(deps)
  expect((await browser.post(`/cli/login/${s.userCode}/approve`)).status).toBe(200)
  const got = await poll(deps, s.deviceCode)
  expect(got.state).toBe('ok')
  return got.session as string
}

const row = (over: Record<string, unknown> = {}) => ({ day: '2023-11-14', tool: 'claude-code', model: 'claude-sonnet', inputTokens: 100, outputTokens: 50, cacheReadTokens: 10, cacheWriteTokens: 5, costUsd: 1.25, ...over })
// The fake clock starts at 2023-11-14T22:13:20Z.
const TODAY = '2023-11-14'

test('login: start, approve in the browser, poll gives a gws_ session once', async () => {
  const { deps } = await setup()
  const s = await start(deps)
  expect(s.deviceCode.length).toBeGreaterThanOrEqual(40)
  expect(s.userCode).toMatch(/^[A-HJ-KM-NP-Z2-9]{8}$/)
  // The link carries no code. The person types the code from their terminal into the page.
  expect(s.verifyUrl).toBe('https://gw.example.com/admin/cli')
  expect(s.expiresInSeconds).toBe(CLI_LOGIN_TTL_MS / 1000)
  expect(s.intervalSeconds).toBeGreaterThan(0)
  expect(await poll(deps, s.deviceCode)).toEqual({ state: 'pending' })

  const browser = await signedIn(deps)
  expect(await (await browser.get(`/cli/login/${s.userCode}`)).json()).toEqual({ userCode: s.userCode, createdAt: deps.now(), ageSeconds: 0, state: 'pending' })
  expect((await browser.post(`/cli/login/${s.userCode.toLowerCase()}/approve`)).status).toBe(200)
  expect((await (await browser.get(`/cli/login/${s.userCode}`)).json() as any).state).toBe('approved')

  const ok = await poll(deps, s.deviceCode)
  expect(ok).toMatchObject({ state: 'ok', expiresAt: deps.now() + SESSION_TTL_MS, user: { id: 'u1', email: 'ada@example.com', role: 'admin' } })
  expect(ok.session).toMatch(/^gws_[A-Za-z0-9_-]{43}$/)
  // The session works in the header.
  const me = await bearer(deps, ok.session).get('/me')
  expect(me.status).toBe(200)
  expect((await me.json() as any).user.id).toBe('u1')
  // A second poll after the claim.
  expect(await poll(deps, s.deviceCode)).toEqual({ state: 'expired' })
})

test('a wrong user code is not found, and an unknown device code reads as expired', async () => {
  const { deps } = await setup()
  await start(deps)
  const browser = await signedIn(deps)
  expect((await browser.get('/cli/login/AAAAAAAA')).status).toBe(404)
  expect((await browser.post('/cli/login/AAAAAAAA/approve')).status).toBe(404)
  expect(await poll(deps, 'x'.repeat(43))).toEqual({ state: 'expired' })
})

test('the poll never returns a session before approval', async () => {
  const { deps } = await setup()
  const s = await start(deps)
  for (let i = 0; i < 3; i++) expect(await poll(deps, s.deviceCode)).toEqual({ state: 'pending' })
  expect(await deps.db.selectFrom('sessions').selectAll().execute()).toEqual([])
})

test('approval needs a signed-in user', async () => {
  const { deps } = await setup()
  const s = await start(deps)
  expect((await client(deps).post(`/cli/login/${s.userCode}/approve`)).status).toBe(401)
  expect((await client(deps).get(`/cli/login/${s.userCode}`)).status).toBe(401)
  expect(await poll(deps, s.deviceCode)).toEqual({ state: 'pending' })
})

test('a viewer can approve, and the CLI session has the same role', async () => {
  const { deps } = await setup()
  await addUser(deps, 'vic', 'viewer')
  const session = await login(deps, await signedIn(deps, 'vic@example.com'))
  const api = bearer(deps, session)
  expect((await (await api.get('/me')).json() as any).user.role).toBe('viewer')
  expect((await api.post('/usage/local', { rows: [row()] })).status).toBe(403)
})

test('approval with a stale session of a disabled user is refused', async () => {
  const { deps } = await setup()
  await addUser(deps, 'eve', 'engineer')
  const eve = await signedIn(deps, 'eve@example.com')
  const s = await start(deps)
  await deps.db.updateTable('users').set({ disabled_at: deps.now() }).where('id', '=', 'eve').execute()
  expect((await eve.post(`/cli/login/${s.userCode}/approve`)).status).toBe(401)
  expect(await poll(deps, s.deviceCode)).toEqual({ state: 'pending' })
})

test('a user who is disabled after approval gets no session', async () => {
  const { deps } = await setup()
  await addUser(deps, 'eve', 'engineer')
  const eve = await signedIn(deps, 'eve@example.com')
  const s = await start(deps)
  await eve.post(`/cli/login/${s.userCode}/approve`)
  await deps.db.updateTable('users').set({ disabled_at: deps.now() }).where('id', '=', 'eve').execute()
  expect(await poll(deps, s.deviceCode)).toEqual({ state: 'expired' })
})

test('an expired request cannot be approved or claimed', async () => {
  const { deps, advance } = await setup()
  const browser = await signedIn(deps)
  const a = await start(deps)
  advance(CLI_LOGIN_TTL_MS + 1)
  expect((await browser.get(`/cli/login/${a.userCode}`)).status).toBe(404)
  expect((await browser.post(`/cli/login/${a.userCode}/approve`)).status).toBe(404)
  expect(await poll(deps, a.deviceCode)).toEqual({ state: 'expired' })
  // Approved in time, claimed too late.
  const b = await start(deps)
  expect((await browser.post(`/cli/login/${b.userCode}/approve`)).status).toBe(200)
  advance(CLI_LOGIN_TTL_MS + 1)
  expect(await poll(deps, b.deviceCode)).toEqual({ state: 'expired' })
})

test('a request is approved once, and claimed once even when two polls race', async () => {
  const { deps } = await setup()
  const browser = await signedIn(deps)
  const s = await start(deps)
  expect((await browser.post(`/cli/login/${s.userCode}/approve`)).status).toBe(200)
  expect((await browser.post(`/cli/login/${s.userCode}/approve`)).status).toBe(404)
  const [a, b] = await Promise.all([poll(deps, s.deviceCode), poll(deps, s.deviceCode)])
  expect([a.state, b.state].sort()).toEqual(['expired', 'ok'])
  expect(await deps.db.selectFrom('sessions').selectAll().execute()).toHaveLength(2) // the browser's and the CLI's
})

test('a gws_ value is stored only as a hash, and never in a response body but the poll', async () => {
  const { deps } = await setup()
  const browser = await signedIn(deps)
  const session = await login(deps, browser)
  const stored = JSON.stringify(await deps.db.selectFrom('sessions').selectAll().execute())
    + JSON.stringify(await deps.db.selectFrom('cli_logins').selectAll().execute())
  expect(stored).not.toContain(session)
  expect(stored).not.toContain(session.slice(4))
  const row = await deps.db.selectFrom('cli_logins').selectAll().executeTakeFirstOrThrow()
  expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/)
  expect(row.session_hash).toMatch(/^[0-9a-f]{64}$/)
  expect(await deps.db.selectFrom('sessions').select('id_hash').where('id_hash', '=', row.session_hash!).executeTakeFirst()).toBeDefined()
  const api = bearer(deps, session)
  expect(await (await api.get('/me')).text()).not.toContain(session)
})

test('at most 20 new login requests a minute, then room again', async () => {
  const { deps, advance } = await setup()
  for (let i = 0; i < MAX_CLI_LOGINS_PER_MINUTE; i++) expect((await client(deps).post('/cli/login')).status).toBe(200)
  const res = await client(deps).post('/cli/login')
  expect(res.status).toBe(429)
  expect((await res.json() as any).error.code).toBe('rate_limited')
  advance(60_001)
  expect((await client(deps).post('/cli/login')).status).toBe(200)
})

test('header session: a write works without the CSRF header, a cookie session still needs it', async () => {
  const { deps } = await setup()
  const browser = await signedIn(deps)
  const session = await login(deps, browser)
  const viaHeader = await bearer(deps, session).post('/usage/local', { rows: [row()] })
  expect(viaHeader.status).toBe(200)
  const viaCookie = client(deps, { csrf: false })
  viaCookie.setCookie(browser.cookie())
  const res = await viaCookie.post('/usage/local', { rows: [row()] })
  expect(res.status).toBe(403)
  expect((await res.json() as any).error.code).toBe('csrf')
})

test('a bad, cookie-like, or expired header session is refused', async () => {
  const { deps, advance } = await setup()
  expect((await bearer(deps, 'gws_nope').get('/me')).status).toBe(401)
  // A gateway token is not a session.
  expect((await bearer(deps, 'gw_abc').get('/me')).status).toBe(401)
  const session = await login(deps, await signedIn(deps))
  advance(SESSION_TTL_MS)
  expect((await bearer(deps, session).get('/me')).status).toBe(401)
})

test('only a Bearer gws_ header skips the CSRF check', async () => {
  const { deps } = await setup()
  const session = await login(deps, await signedIn(deps))
  const app = createApp(deps)
  const post = (authorization: string) => app.request('/admin/api/usage/local', { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify({ rows: [row()] }) })
  expect((await post(`Basic ${session}`)).status).toBe(403)
  expect((await post(`Bearer ${session.slice(4)}`)).status).toBe(403)
  expect((await post(`Bearer ${session}`)).status).toBe(200)
})

test('signout with a header session ends it', async () => {
  const { deps } = await setup()
  const session = await login(deps, await signedIn(deps))
  const api = bearer(deps, session)
  expect((await api.post('/signout')).status).toBe(200)
  expect((await api.get('/me')).status).toBe(401)
})

// ----- local usage -----

const engineerApi = async (deps: Deps, id = 'eve') => {
  await addUser(deps, id, 'engineer')
  return bearer(deps, await login(deps, await signedIn(deps, `${id}@example.com`)))
}

test('usage: an engineer posts rows, they are stored for that user with a source and time', async () => {
  const { deps } = await setup()
  const api = await engineerApi(deps)
  const res = await api.post('/usage/local', { rows: [row(), row({ model: 'other' })] })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ stored: 2, replaced: 0 })
  const rows = await deps.db.selectFrom('local_usage').selectAll().orderBy('model').execute()
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({ user_id: 'eve', day: TODAY, tool: 'claude-code', model: 'claude-sonnet', input_tokens: 100, output_tokens: 50, cache_read_tokens: 10, cache_write_tokens: 5, cost_usd: 1.25, source: 'cli', reported_at: deps.now() })
})

test('usage: the same day again replaces the row and counts it', async () => {
  const { deps, advance } = await setup()
  const api = await engineerApi(deps)
  await api.post('/usage/local', { rows: [row(), row({ model: 'other' })] })
  advance(1000)
  const res = await api.post('/usage/local', { rows: [row({ inputTokens: 999, costUsd: 9 }), row({ day: '2023-11-13' })] })
  expect(await res.json()).toEqual({ stored: 2, replaced: 1 })
  const rows = await deps.db.selectFrom('local_usage').selectAll().execute()
  expect(rows).toHaveLength(3)
  const again = rows.find((r) => r.day === TODAY && r.model === 'claude-sonnet')!
  expect(again).toMatchObject({ input_tokens: 999, cost_usd: 9, reported_at: deps.now() })
})

test('usage: two rows with the same key in one request keep the last one', async () => {
  const { deps } = await setup()
  const api = await engineerApi(deps)
  const res = await api.post('/usage/local', { rows: [row({ inputTokens: 1 }), row({ inputTokens: 2 })] })
  expect(await res.json()).toEqual({ stored: 1, replaced: 0 })
  expect((await deps.db.selectFrom('local_usage').select('input_tokens').execute()).map((r) => r.input_tokens)).toEqual([2])
})

test('usage: one user cannot write rows for another user', async () => {
  const { deps } = await setup()
  const eve = await engineerApi(deps, 'eve')
  const fay = await engineerApi(deps, 'fay')
  await eve.post('/usage/local', { rows: [row({ inputTokens: 1 })] })
  // A user field is refused, and fay's own post leaves eve's row alone.
  expect((await fay.post('/usage/local', { rows: [{ ...row(), userId: 'eve' }] })).status).toBe(400)
  expect((await fay.post('/usage/local', { userId: 'eve', rows: [row()] })).status).toBe(400)
  await fay.post('/usage/local', { rows: [row({ inputTokens: 7 })] })
  const rows = await deps.db.selectFrom('local_usage').select(['user_id', 'input_tokens']).orderBy('user_id').execute()
  expect(rows).toEqual([{ user_id: 'eve', input_tokens: 1 }, { user_id: 'fay', input_tokens: 7 }])
})

test('usage: a viewer cannot post, nobody signed in cannot post', async () => {
  const { deps } = await setup()
  await addUser(deps, 'vic', 'viewer')
  const viewer = await signedIn(deps, 'vic@example.com')
  expect((await viewer.post('/usage/local', { rows: [row()] })).status).toBe(403)
  expect((await client(deps).post('/usage/local', { rows: [row()] })).status).toBe(401)
})

test('usage: validation, one case for each rule', async () => {
  const { deps } = await setup()
  const api = await engineerApi(deps)
  const bad = async (rows: unknown[], body: Record<string, unknown> = {}) => {
    const res = await api.post('/usage/local', { rows, ...body })
    expect(res.status, JSON.stringify(rows).slice(0, 120)).toBe(400)
    expect((await res.json() as any).error.code).toBe('invalid_input')
  }
  await bad([])
  await bad(Array.from({ length: 2001 }, (_, i) => row({ model: `m${i}` })))
  await bad([row({ day: '2023-11-15' })]) // in the future
  await bad([row({ day: '2022-10-09' })]) // older than 400 days
  await bad([row({ day: '2023-02-30' })]) // not a real date
  await bad([row({ day: '14/11/2023' })])
  await bad([row({ day: '2023-1-5' })])
  await bad([row({ inputTokens: -1 })])
  await bad([row({ outputTokens: 1.5 })])
  await bad([row({ cacheReadTokens: '5' })])
  await bad([row({ cacheWriteTokens: 3e9 })]) // does not fit a 32-bit column
  await bad([row({ costUsd: -0.01 })])
  await bad([row({ costUsd: Number.NaN })])
  await bad([row({ tool: '' })])
  await bad([row({ tool: 'x'.repeat(101) })])
  await bad([row({ model: 'a\nb' })])
  await bad([row({ model: 'a\u0000b' })])
  await bad([row({ model: '' })])
  await bad([{ day: TODAY, tool: 't', model: 'm' }]) // fields missing
  await bad([row({ extra: 1 })])
  expect(await deps.db.selectFrom('local_usage').selectAll().execute()).toEqual([])
  // The edges are accepted: today, exactly 400 days back, 2000 rows, 100 characters.
  expect((await api.post('/usage/local', { rows: [row({ day: TODAY }), row({ day: '2022-10-10', model: 'old' }), row({ tool: 't'.repeat(100), model: 'é'.repeat(100) })] })).status).toBe(200)
  expect((await api.post('/usage/local', { rows: Array.from({ length: 2000 }, (_, i) => row({ model: `bulk${i}` })) })).status).toBe(200)
  expect(await deps.db.selectFrom('local_usage').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst()).toMatchObject({ n: 2003 })
})

test('usage: one bad row stores nothing from the request', async () => {
  const { deps } = await setup()
  const api = await engineerApi(deps)
  expect((await api.post('/usage/local', { rows: [row(), row({ model: 'b', inputTokens: -1 })] })).status).toBe(400)
  expect(await deps.db.selectFrom('local_usage').selectAll().execute()).toEqual([])
})

test('usage: a viewer reads rows with totals, filtered by range and user', async () => {
  const { deps } = await setup()
  const eve = await engineerApi(deps, 'eve')
  const fay = await engineerApi(deps, 'fay')
  await eve.post('/usage/local', { rows: [row({ costUsd: 1 }), row({ day: '2023-11-10', costUsd: 2 })] })
  await fay.post('/usage/local', { rows: [row({ tool: 'codex', model: 'gpt', costUsd: 4, inputTokens: 1000 })] })
  await addUser(deps, 'vic', 'viewer')
  const viewer = await signedIn(deps, 'vic@example.com')
  const all = await (await viewer.get('/usage/local')).json() as any
  expect(all.rows).toHaveLength(3)
  expect(all.rows[0]).toEqual({ day: TODAY, user: 'eve', userName: 'eve', tool: 'claude-code', model: 'claude-sonnet', inputTokens: 100, outputTokens: 50, cacheReadTokens: 10, cacheWriteTokens: 5, costUsd: 1, source: 'cli', reportedAt: deps.now() })
  expect(all.totals).toEqual({ rows: 3, inputTokens: 1200, outputTokens: 150, cacheReadTokens: 30, cacheWriteTokens: 15, costUsd: 7 })
  expect(all.truncated).toBe(false)
  const one = await (await viewer.get('/usage/local?user=fay')).json() as any
  expect(one.rows.map((r: any) => r.user)).toEqual(['fay'])
  expect(one.totals.costUsd).toBe(4)
  const from = Date.parse('2023-11-14T00:00:00Z')
  const recent = await (await viewer.get(`/usage/local?from=${from}&to=${from + 86_400_000}`)).json() as any
  expect(recent.rows).toHaveLength(2)
  expect((await viewer.get('/usage/local?from=5&to=1')).status).toBe(400)
  expect((await client(deps).get('/usage/local')).status).toBe(401)
  expect(MAX_LOCAL_ROWS).toBeGreaterThan(2000)
})

test('overview: localUsage lists top lines for the filter range, apart from the totals', async () => {
  const { deps } = await setup()
  const before = await (await (await signedIn(deps)).get('/overview')).json() as any
  expect(before.localUsage).toEqual([])
  const eve = await engineerApi(deps, 'eve')
  await eve.post('/usage/local', { rows: [
    row({ costUsd: 3 }), row({ day: '2023-11-13', costUsd: 2 }), row({ tool: 'codex', model: 'gpt', costUsd: 10 }),
    row({ day: '2023-10-01', costUsd: 500 }),
  ] })
  const admin = await signedIn(deps)
  const body = await (await admin.get('/overview')).json() as any
  expect(body.localUsage).toEqual([
    { user: 'eve', tool: 'codex', model: 'gpt', costUsd: 10, inputTokens: 100, outputTokens: 50 },
    { user: 'eve', tool: 'claude-code', model: 'claude-sonnet', costUsd: 5, inputTokens: 200, outputTokens: 100 },
  ])
  // Not in spend totals, caps, or alerts.
  expect(body.totals).toEqual(before.totals)
  expect(body.series).toEqual(before.series)
  expect(await measure(deps.db, { type: 'all', value: '' }, 'spend', 0, deps.now() + 1)).toBe(0)
  expect(await measure(deps.db, { type: 'owner', value: 'eve' }, 'calls', 0, deps.now() + 1)).toBe(0)
})

test('the approve page shows how long ago the request was made', async () => {
  const { deps, advance } = await setup()
  const browser = await signedIn(deps)
  const s = await start(deps)
  advance(95_000)
  expect(((await (await browser.get(`/cli/login/${s.userCode}`)).json()) as any).ageSeconds).toBe(95)
})

test('10 wrong user codes in 10 minutes lock lookups for that user, and the right code then fails too', async () => {
  const { deps, advance } = await setup()
  const browser = await signedIn(deps)
  const s = await start(deps)
  for (let i = 0; i < 10; i++) expect((await browser.get('/cli/login/AAAAAAAA')).status).toBe(404)
  const locked = await browser.get(`/cli/login/${s.userCode}`)
  expect(locked.status).toBe(429)
  expect(((await locked.json()) as any).error.code).toBe('rate_limited')
  expect((await browser.post(`/cli/login/${s.userCode}/approve`)).status).toBe(429)
  // Another signed-in user is not affected.
  await addUser(deps, 'eve', 'engineer')
  const eve = await signedIn(deps, 'eve@example.com')
  expect((await eve.get(`/cli/login/${s.userCode}`)).status).toBe(200)
  advance(10 * 60 * 1000 + 1)
  const fresh = await start(deps)
  expect((await browser.get(`/cli/login/${fresh.userCode}`)).status).toBe(200)
})
