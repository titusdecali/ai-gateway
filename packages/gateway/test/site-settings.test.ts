import { expect, test } from 'vitest'
import { ensureInstance } from '../src/instance'
import { getSetting } from '../src/settings'
import { readSiteSecret, siteSource } from '../src/site'
import { envMasterKey, newMasterKeyBase64 } from '../src/vault'
import { rotateMasterKey } from '../src/vault-rotate'
import { cloudflareSender } from '../src/email/cloudflare'
import { client } from './admin-helpers'
import { makeDeps } from './helpers'

// app.request() serves http://localhost, so this is the Origin a browser on it sends.
const ORIGIN = 'http://localhost'
const owner = { email: 'owner@example.com', name: 'Owner', password: 'correct horse battery' }
const RESEND_KEY = 're_test_key_1234567890abcd'

/** A gateway with no server settings, claimed by its owner. Every outgoing call is recorded. */
async function claimed(opts: { resendStatus?: number } = {}) {
  const calls: { url: string; body: any; auth: string | null }[] = []
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get('authorization') })
    return new Response('{}', { status: opts.resendStatus ?? 200 })
  }) as unknown as typeof fetch
  const { deps } = await makeDeps(fakeFetch)
  deps.site = siteSource({ publicUrl: null, email: null, emailFrom: null, oidc: {} })
  await ensureInstance(deps.db, deps.now())
  const admin = client(deps, { origin: ORIGIN })
  expect((await admin.post('/setup', owner)).status).toBe(200)
  return { deps, admin, calls }
}

test('setup keeps the address the browser used, so nobody types it', async () => {
  const { deps, admin } = await claimed()
  expect(await getSetting(deps.db, 'site.address')).toBe(ORIGIN)
  const body = await (await admin.get('/settings')).json() as any
  expect(body.address).toEqual({ value: ORIGIN, fromServer: false })
  expect(body.sso[0].returnAddress).toBe(`${ORIGIN}/admin/api/signin/oidc/google/callback`)
})

test('an address set on the server is never replaced', async () => {
  const { deps } = await makeDeps()
  deps.serverUrl = deps.publicUrl = 'http://localhost'
  deps.site = siteSource({ publicUrl: 'http://localhost', email: null, emailFrom: null, oidc: {} })
  await ensureInstance(deps.db, deps.now())
  const admin = client(deps, { origin: ORIGIN })
  await admin.post('/setup', owner)
  expect(await getSetting(deps.db, 'site.address')).toBeNull()
  expect((await admin.put('/settings/address', { address: 'https://other.example.com' })).status).toBe(409)
})

test('a saved address that is wrong does not lock anyone out', async () => {
  const { admin } = await claimed()
  expect((await admin.put('/settings/address', { address: 'https://somewhere-else.example.com/path' })).status).toBe(200)
  // The cross-site check still trusts the address the request came to, so the admin can fix it.
  const res = await admin.put('/settings/address', { address: ORIGIN })
  expect(res.status).toBe(200)
  expect((await admin.put('/settings/address', { address: 'not a url' })).status).toBe(400)
})

test('an email service saved on the page sends a test email to the admin, and the key never comes back', async () => {
  const { deps, admin, calls } = await claimed()
  expect((await admin.put('/settings/email', { service: 'resend', from: 'Gateway <alerts@example.com>' })).status).toBe(400)
  expect((await admin.put('/settings/email', { service: 'resend', from: 'alerts@example.com', key: RESEND_KEY })).status).toBe(200)

  const text = await (await admin.get('/settings')).text()
  expect(text).not.toContain(RESEND_KEY)
  expect(JSON.parse(text).email).toEqual({ fromServer: false, sender: 'resend', from: 'alerts@example.com', service: 'resend', keyLast4: 'abcd', works: true })

  const sent = await admin.post('/settings/email/test')
  expect(sent.status).toBe(200)
  expect(await sent.json()).toEqual({ ok: true, to: 'owner@example.com' })
  expect(calls[0]).toMatchObject({ url: 'https://api.resend.com/emails', auth: `Bearer ${RESEND_KEY}`, body: { from: 'alerts@example.com', to: ['owner@example.com'] } })

  // Changing only the From address keeps the saved key.
  expect((await admin.put('/settings/email', { service: 'resend', from: 'ops@example.com', key: '' })).status).toBe(200)
  expect(deps.emailFrom).toBe('ops@example.com')
  // A new service needs its own key.
  expect((await admin.put('/settings/email', { service: 'postmark', from: 'ops@example.com' })).status).toBe(400)

  expect((await admin.del('/settings/email')).status).toBe(200)
  expect(deps.email).toBeNull()
  expect(await readSiteSecret(deps.db, deps.masterKey, 'email')).toBeNull()
})

test('a refused test email says what to check', async () => {
  const { admin } = await claimed({ resendStatus: 403 })
  await admin.put('/settings/email', { service: 'resend', from: 'alerts@example.com', key: RESEND_KEY })
  const res = await admin.post('/settings/email/test')
  expect(res.status).toBe(502)
  const { error } = await res.json() as any
  expect(error.message).toBe('Resend refused the email.')
  expect(error.fix).toContain('verified with Resend')
})

test('an email service set on the server cannot be changed on the page', async () => {
  const { deps } = await makeDeps()
  const server = { name: 'postmark', send: async () => {} }
  deps.email = server
  deps.emailFrom = 'alerts@example.com'
  deps.site = siteSource({ publicUrl: null, email: server, emailFrom: 'alerts@example.com', oidc: {} })
  await ensureInstance(deps.db, deps.now())
  const admin = client(deps, { origin: ORIGIN })
  await admin.post('/setup', owner)
  expect((await admin.put('/settings/email', { service: 'resend', from: 'a@example.com', key: RESEND_KEY })).status).toBe(409)
  expect((await (await admin.get('/settings')).json() as any).email).toMatchObject({ fromServer: true, sender: 'postmark', works: true })
})

test('single sign-on saved on the page turns the provider on, and the secret stays sealed', async () => {
  const { deps, admin } = await claimed()
  expect((await admin.put('/settings/sso/google', { clientId: 'abc.apps.googleusercontent.com' })).status).toBe(400)
  expect((await admin.put('/settings/sso/google', { clientId: 'abc.apps.googleusercontent.com', secret: 'GOCSPX-secret-value' })).status).toBe(200)
  expect(Object.keys(deps.oidc ?? {})).toEqual(['google'])
  const state = await (await admin.get('/state')).json() as any
  expect(state.signIn.oidc).toEqual(['google'])
  const text = await (await admin.get('/settings')).text()
  expect(text).not.toContain('GOCSPX-secret-value')

  expect((await admin.put('/settings/sso/microsoft', { clientId: 'id', secret: 's', tenant: 'common' })).status).toBe(400)
  expect((await admin.put('/settings/sso/okta', { clientId: 'id', secret: 'okta-secret', domain: 'https://dev-123.okta.com/' })).status).toBe(200)
  expect((await getSetting(deps.db, 'site.sso')).okta).toEqual({ domain: 'dev-123.okta.com', clientId: 'id' })
  expect((await admin.put('/settings/sso/nope', { clientId: 'id', secret: 's' })).status).toBe(404)

  expect((await admin.del('/settings/sso/google')).status).toBe(200)
  expect(Object.keys(deps.oidc ?? {})).toEqual(['okta'])
})

test('rotating the master key moves the saved secrets too', async () => {
  const { deps, admin } = await claimed()
  await admin.put('/settings/email', { service: 'resend', from: 'alerts@example.com', key: RESEND_KEY })
  const newKey = await envMasterKey(newMasterKeyBase64())
  expect(await rotateMasterKey(deps.db, deps.masterKey, newKey)).toMatchObject({ rewrapped: 1 })
  expect(await readSiteSecret(deps.db, newKey, 'email')).toBe(RESEND_KEY)
})

test('a Cloudflare sender reports the domain setup error', async () => {
  const { deps } = await makeDeps()
  deps.site = siteSource({ publicUrl: null, email: cloudflareSender({ send: async () => { throw Object.assign(new Error('x'), { code: 'E_SENDER_DOMAIN_NOT_CONFIGURED' }) } }), emailFrom: 'alerts@example.com', oidc: {} })
  await ensureInstance(deps.db, deps.now())
  const admin2 = client(deps, { origin: ORIGIN })
  await admin2.post('/setup', owner)

  const res = await admin2.post('/settings/email/test')
  expect(res.status).toBe(502)
  const { error } = await res.json() as any
  expect(error.message.startsWith('Cloudflare')).toBe(true)
  expect(error.fix).toContain('Email Sending')
})

test('only an admin can read or change these settings', async () => {
  const { deps } = await claimed()
  const anon = client(deps, { origin: ORIGIN })
  expect((await anon.get('/settings')).status).toBe(401)
  expect((await anon.put('/settings/email', { service: 'resend', from: 'a@example.com', key: RESEND_KEY })).status).toBe(401)
})
