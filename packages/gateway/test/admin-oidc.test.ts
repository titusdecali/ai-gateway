import { describe, expect, test } from 'vitest'
import { checkIdClaims, googleIssuerOk, microsoftClaims, microsoftIssuerOk, oktaIssuerOk } from '../src/admin/oidc'
import type { OidcClaims, OidcClient } from '../src/admin/oidc-types'
import { SESSION_TTL_MS } from '../src/admin/session'
import { readConfig } from '../src/config'
import { hashToken } from '../src/tokens'
import { addUser, client } from './admin-helpers'
import { makeDeps, seed } from './helpers'

const TEN_MINUTES = 10 * 60 * 1000

/** A fake provider. It records what the gateway sent and returns the claims set in `next`. */
function fakeProvider() {
  const calls: { code: string; verifier: string; nonce: string }[] = []
  const state: { next: OidcClaims | Error } = { next: { email: 'ada@example.com', emailVerified: true, name: 'Ada' } }
  const oidc: OidcClient = {
    authUrl: (s, verifier, nonce) => {
      const u = new URL('https://idp.example.com/authorize')
      u.searchParams.set('state', s)
      u.searchParams.set('nonce', nonce)
      u.searchParams.set('verifier_for_test', verifier)
      return u
    },
    exchange: async (code, verifier, nonce) => {
      calls.push({ code, verifier, nonce })
      if (state.next instanceof Error) throw state.next
      return state.next
    },
  }
  return { oidc, calls, state }
}

const setup = async () => {
  const ctx = await makeDeps()
  await seed(ctx.deps)
  const fake = fakeProvider()
  ctx.deps.oidc = { google: fake.oidc }
  const c = client(ctx.deps)
  return { ...ctx, fake, c }
}

/** Starts a sign-in and returns the state and nonce the gateway gave the provider. */
async function start(c: ReturnType<typeof client>) {
  const res = await c.get('/signin/oidc/google')
  const to = new URL(res.headers.get('location')!)
  return { res, to, state: to.searchParams.get('state')!, nonce: to.searchParams.get('nonce')!, verifier: to.searchParams.get('verifier_for_test')! }
}

const callback = (c: ReturnType<typeof client>, state: string, code = 'abc') =>
  c.get(`/signin/oidc/google/callback?code=${code}&state=${encodeURIComponent(state)}`)
const target = (res: Response) => res.headers.get('location')

test('start: redirects to the provider and stores only the hash of the state', async () => {
  const { deps, c } = await setup()
  const { res, state, nonce, verifier } = await start(c)
  expect(res.status).toBe(302)
  expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const rows = await deps.db.selectFrom('login_codes').selectAll().where('purpose', '=', 'oidc_state').execute()
  expect(rows).toHaveLength(1)
  expect(JSON.stringify(rows[0])).not.toContain(state)
  expect(rows[0]!.expires_at - rows[0]!.created_at).toBe(TEN_MINUTES)
  expect(JSON.parse(rows[0]!.data!)).toMatchObject({ provider: 'google', codeVerifier: verifier, nonce })
  // The browser cookie's value is not stored, only its hash.
  expect(JSON.parse(rows[0]!.data!).browserHash).toMatch(/^[0-9a-f]{64}$/)
  expect(res.headers.get('set-cookie')).toMatch(/^gw_oidc=[A-Za-z0-9_-]{43};.*HttpOnly/)
  expect(rows[0]!.code_hash).toBe(await hashToken(`oidc:google:${state}`))
})

test('a provider that is not configured is 404, at start and at callback', async () => {
  const { c } = await setup()
  const a = await c.get('/signin/oidc/microsoft')
  expect(a.status).toBe(404)
  expect((await a.json() as any).error.code).toBe('not_found')
  expect((await c.get('/signin/oidc/microsoft/callback?code=x&state=y')).status).toBe(404)
  expect((await c.get('/signin/oidc/nope')).status).toBe(404)
  expect((await c.get('/signin/oidc/constructor')).status).toBe(404)
})

test('start with no providers at all is 404', async () => {
  const { deps } = await setup()
  deps.oidc = undefined
  expect((await client(deps).get('/signin/oidc/google')).status).toBe(404)
})

test('success: checks the verifier and nonce, creates a session, and redirects to /admin', async () => {
  const { deps, c, fake } = await setup()
  const { state, nonce, verifier } = await start(c)
  const res = await callback(c, state, 'the-code')
  expect(res.status).toBe(302)
  expect(target(res)).toBe('/admin')
  expect(fake.calls).toEqual([{ code: 'the-code', verifier, nonce }])
  const cookie = res.headers.getSetCookie().find((x) => x.startsWith('gw_session='))!
  expect(cookie).toMatch(/^gw_session=[A-Za-z0-9_-]{43};/)
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain(`Max-Age=${SESSION_TTL_MS / 1000}`)
  const me = await (await c.get('/me')).json() as any
  expect(me.user).toMatchObject({ id: 'u1', email: 'ada@example.com' })
})

test('the email from the provider matches without regard to case', async () => {
  const { c, fake } = await setup()
  fake.state.next = { email: ' Ada@Example.COM ', emailVerified: true, name: null }
  const { state } = await start(c)
  expect(target(await callback(c, state))).toBe('/admin')
})

test('unknown state', async () => {
  const { c, fake } = await setup()
  const res = await callback(c, 'never-issued')
  expect(target(res)).toBe('/admin?signin_error=state_invalid')
  expect(res.headers.getSetCookie().some((x) => x.startsWith('gw_session='))).toBe(false)
  expect(fake.calls).toHaveLength(0)
})

test('missing state or code', async () => {
  const { c } = await setup()
  expect(target(await c.get('/signin/oidc/google/callback'))).toBe('/admin?signin_error=state_invalid')
  const { state } = await start(c)
  expect(target(await c.get(`/signin/oidc/google/callback?state=${state}`))).toBe('/admin?signin_error=provider_error')
})

test('reused state', async () => {
  const { c } = await setup()
  const { state } = await start(c)
  expect(target(await callback(c, state))).toBe('/admin')
  expect(target(await callback(c, state))).toBe('/admin?signin_error=state_invalid')
})

test('expired state', async () => {
  const { c, advance, fake } = await setup()
  const { state } = await start(c)
  advance(TEN_MINUTES + 1)
  expect(target(await callback(c, state))).toBe('/admin?signin_error=state_invalid')
  expect(fake.calls).toHaveLength(0)
})

test('a state made for one provider does not work at another', async () => {
  const { deps, c } = await setup()
  deps.oidc = { google: fakeProvider().oidc, okta: fakeProvider().oidc }
  const { state } = await start(c)
  expect(target(await c.get(`/signin/oidc/okta/callback?code=a&state=${state}`))).toBe('/admin?signin_error=state_invalid')
})

test('unverified email', async () => {
  const { c, fake } = await setup()
  fake.state.next = { email: 'ada@example.com', emailVerified: false, name: 'Ada' }
  const { state } = await start(c)
  const res = await callback(c, state)
  expect(target(res)).toBe('/admin?signin_error=email_not_verified')
  expect(res.headers.getSetCookie().some((x) => x.startsWith('gw_session='))).toBe(false)
})

test('no email in the claims', async () => {
  const { c, fake } = await setup()
  fake.state.next = { email: null, emailVerified: true, name: 'Ada' }
  const { state } = await start(c)
  expect(target(await callback(c, state))).toBe('/admin?signin_error=email_not_verified')
})

test('unknown email is refused and no user is created', async () => {
  const { deps, c, fake } = await setup()
  fake.state.next = { email: 'stranger@example.com', emailVerified: true, name: 'S' }
  const { state } = await start(c)
  const res = await callback(c, state)
  expect(target(res)).toBe('/admin?signin_error=not_invited')
  expect(res.headers.getSetCookie().some((x) => x.startsWith('gw_session='))).toBe(false)
  expect(await deps.db.selectFrom('users').select('id').execute()).toHaveLength(1)
})

test('disabled user is refused', async () => {
  const { deps, c, fake } = await setup()
  await addUser(deps, 'u2', 'viewer', 'bob@example.com')
  await deps.db.updateTable('users').set({ disabled_at: deps.now() }).where('id', '=', 'u2').execute()
  fake.state.next = { email: 'bob@example.com', emailVerified: true, name: 'Bob' }
  const { state } = await start(c)
  expect(target(await callback(c, state))).toBe('/admin?signin_error=not_invited')
})

test('a provider failure gives a fixed code and no provider text', async () => {
  const { c, fake } = await setup()
  fake.state.next = new Error('invalid_grant: secret-detail-from-provider')
  const { state } = await start(c)
  const res = await callback(c, state)
  expect(target(res)).toBe('/admin?signin_error=provider_error')
  expect(await res.text()).not.toContain('secret-detail')
})

test('an error sent back by the provider is not copied into the redirect', async () => {
  const { c } = await setup()
  const { state } = await start(c)
  const res = await c.get(`/signin/oidc/google/callback?error=access_denied&error_description=evil%20text&state=${state}`)
  expect(target(res)).toBe('/admin?signin_error=provider_error')
})

test('/state lists a configured provider', async () => {
  const { c } = await setup()
  expect((await (await c.get('/state')).json() as any).signIn.oidc).toEqual(['google'])
})

const base = { DATABASE_URL: 'sqlite:./g.db', GW_MASTER_KEY: 'abc', PUBLIC_URL: 'https://gw.example.com' }
const google = { OIDC_GOOGLE_CLIENT_ID: 'id', OIDC_GOOGLE_CLIENT_SECRET: 'shh-google' }
const microsoft = { OIDC_MICROSOFT_TENANT: 'contoso.onmicrosoft.com', OIDC_MICROSOFT_CLIENT_ID: 'id', OIDC_MICROSOFT_CLIENT_SECRET: 'shh-ms' }
const okta = { OIDC_OKTA_DOMAIN: 'dev-1.okta.com', OIDC_OKTA_CLIENT_ID: 'id', OIDC_OKTA_CLIENT_SECRET: 'shh-okta' }
const msg = (env: Record<string, string | undefined>) => { const r = readConfig(env); return r.ok ? null : r.message }

test('config: no OIDC variables means no providers', () => {
  expect(readConfig(base)).toMatchObject({ ok: true, oidc: {} })
})

test('config: a full set per provider is read', () => {
  const r = readConfig({ ...base, ...google, ...microsoft, ...okta })
  expect(r).toMatchObject({ ok: true, oidc: {
    google: { clientId: 'id', clientSecret: 'shh-google' },
    microsoft: { tenant: 'contoso.onmicrosoft.com', clientId: 'id', clientSecret: 'shh-ms' },
    okta: { domain: 'dev-1.okta.com', clientId: 'id', clientSecret: 'shh-okta' },
  } })
})

test.each([
  ['google', google, 'OIDC_GOOGLE_CLIENT_SECRET'],
  ['microsoft', microsoft, 'OIDC_MICROSOFT_TENANT'],
  ['microsoft', microsoft, 'OIDC_MICROSOFT_CLIENT_ID'],
  ['okta', okta, 'OIDC_OKTA_DOMAIN'],
])('config: %s with %s missing names the missing variable', (_p, vars, missing) => {
  const m = msg({ ...base, ...vars, [missing]: undefined })
  expect(m).toContain(missing)
  expect(m).not.toContain('shh-')
})

test('config: OIDC needs PUBLIC_URL', () => {
  expect(msg({ DATABASE_URL: base.DATABASE_URL, GW_MASTER_KEY: 'abc', ...google })).toContain('PUBLIC_URL')
})

test.each([
  ['OIDC_OKTA_DOMAIN', 'evil.com/x?'], ['OIDC_OKTA_DOMAIN', 'https://a.okta.com'],
  ['OIDC_MICROSOFT_TENANT', 'a/b'], ['OIDC_MICROSOFT_TENANT', 'common'],
])('config: %s=%s is refused', (name, value) => {
  const vars = name.includes('OKTA') ? okta : microsoft
  expect(msg({ ...base, ...vars, [name]: value })).toContain(name)
})

test('a callback in a browser that did not start the sign-in is refused', async () => {
  const { deps, c, fake } = await setup()
  const { state } = await start(c)
  // Another browser has the callback link but not the cookie.
  const other = client(deps)
  expect(target(await callback(other, state))).toBe('/admin?signin_error=state_invalid')
  expect(fake.calls).toHaveLength(0)
  expect((await other.get('/me')).status).toBe(401)
  // The state was spent by that try, so the first browser cannot finish either.
  expect(target(await callback(c, state))).toBe('/admin?signin_error=state_invalid')
})

test('a callback with the cookie of another sign-in is refused', async () => {
  const { deps, c, fake } = await setup()
  const first = await start(c)
  const other = client(deps)
  await start(other)
  expect(target(await callback(other, first.state))).toBe('/admin?signin_error=state_invalid')
  expect(fake.calls).toHaveLength(0)
})

test('at most 20 sign-in starts a minute', async () => {
  const { deps, advance } = await setup()
  for (let i = 0; i < 20; i++) expect((await client(deps).get('/signin/oidc/google')).headers.get('location')).not.toContain('signin_error')
  expect(target(await client(deps).get('/signin/oidc/google'))).toBe('/admin?signin_error=provider_error')
  advance(60_001)
  expect((await client(deps).get('/signin/oidc/google')).headers.get('location')).not.toContain('signin_error')
})

describe('ID token checks', () => {
  const now = 1_800_000_000_000
  const good = { iss: 'https://accounts.google.com', aud: 'client-1', exp: now / 1000 + 60, nonce: 'n1', email: 'ada@example.com' }
  const expect1 = { clientId: 'client-1', nonce: 'n1', issuerOk: googleIssuerOk }
  test('a good token passes', () => {
    expect(checkIdClaims(good, expect1, now)).toBe(good)
    expect(checkIdClaims({ ...good, aud: ['client-1', 'other'], azp: 'client-1' }, expect1, now).email).toBe('ada@example.com')
  })
  test.each([
    ['wrong audience', { ...good, aud: 'someone-else' }, 'audience'],
    ['several audiences and another authorized party', { ...good, aud: ['client-1', 'other'], azp: 'other' }, 'authorized party'],
    ['wrong nonce', { ...good, nonce: 'n2' }, 'nonce'],
    ['wrong issuer', { ...good, iss: 'https://accounts.example.com' }, 'issuer'],
    ['no issuer', { ...good, iss: undefined }, 'issuer'],
    ['expired', { ...good, exp: now / 1000 - 1 }, 'expired'],
    ['no expiry', { ...good, exp: undefined }, 'expired'],
  ])('%s is refused', (_name, claims, word) => {
    expect(() => checkIdClaims(claims as Record<string, unknown>, expect1, now)).toThrow(word)
  })
  test('issuer rules per provider', () => {
    expect(oktaIssuerOk('acme.okta.com')('https://acme.okta.com')).toBe(true)
    expect(oktaIssuerOk('acme.okta.com')('https://evil.okta.com')).toBe(false)
    const tenant = '11111111-2222-3333-4444-555555555555'
    expect(microsoftIssuerOk(tenant)(`https://login.microsoftonline.com/${tenant}/v2.0`)).toBe(true)
    expect(microsoftIssuerOk(tenant)('https://login.microsoftonline.com/99999999-2222-3333-4444-555555555555/v2.0')).toBe(false)
    expect(microsoftIssuerOk('contoso.com')(`https://login.microsoftonline.com/${tenant}/v2.0`)).toBe(true)
    expect(microsoftIssuerOk('contoso.com')('https://evil.example/v2.0')).toBe(false)
  })
  test('a Microsoft email counts as verified only with the xms_edov claim', () => {
    expect(microsoftClaims({ email: 'ada@example.com', xms_edov: true, name: 'Ada' })).toEqual({ email: 'ada@example.com', emailVerified: true, name: 'Ada' })
    expect(microsoftClaims({ email: 'ada@example.com', name: 'Ada' }).emailVerified).toBe(false)
    expect(microsoftClaims({ email: 'ada@example.com', xms_edov: false }).emailVerified).toBe(false)
    expect(microsoftClaims({ xms_edov: true })).toEqual({ email: null, emailVerified: false, name: null })
  })
})
