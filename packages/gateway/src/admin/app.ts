import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { AdminInputError } from '../catalog/admin'
import { describeError, errorBody, fail, GatewayError } from '../errors'
import type { Deps } from '../pipeline'
import { csrfGuard, endSession, isSecure, normalizeEmail, publicUser, readBody, requireRole, sessionUser, startSession, type AdminEnv } from './session'
import { openClaimWindow } from '../instance'
import { rememberAddress } from '../site'
import { hashPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './password'
import { createOidcState, enabledUserIdByEmail, needsSetup, sendSigninCode, useOidcState, usePassword, useSetupCode, useSigninCode } from './signin'

// Admin request bodies are small forms. 1 MB is far more than any of them needs.
const MAX_ADMIN_BODY_BYTES = 1024 * 1024

const email = z.string().min(3).max(200).regex(/^[^@\s,;<>"()]+@[^@\s,;<>"()]+\.[^@\s,;<>"()]+$/, 'not an email address')
const noControlChars = /^[^\x00-\x1f\x7f]*$/
const personName = z.string().min(1).max(100).regex(noControlChars, 'must not hold control characters')
const newPassword = z.string().min(MIN_PASSWORD_LENGTH, `must be at least ${MIN_PASSWORD_LENGTH} characters`).max(MAX_PASSWORD_LENGTH)

// Ties a single sign-on to the browser that started it.
const OIDC_COOKIE = 'gw_oidc'

const countUsers = async (deps: Pick<Deps, 'db'>) => Number((await deps.db.selectFrom('users').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst())?.n ?? 0)

/** Other route files register through this, so each one gets the guards above them. */
export type AdminApp = Hono<AdminEnv>

/**
 * The admin API, mounted at /admin/api. Every route checks the session and the role itself.
 * No route returns a secret.
 */
export function createAdminApp(deps: Deps, extend: ((app: AdminApp) => void)[] = []): AdminApp {
  const app: AdminApp = new Hono<AdminEnv>()

  app.onError((err, c) => {
    if (err instanceof GatewayError) return c.json(errorBody(err), err.status as 400)
    if (err instanceof AdminInputError) return c.json(errorBody(fail('invalid_input', err.message, 'Change the value and try again.')), 400)
    console.error(`gateway: unhandled error in the admin API. ${describeError(err)}`)
    return c.json(errorBody(fail('internal_error', 'The gateway hit an internal error.', 'Try again. If it keeps failing, look at the server log.')), 500)
  })

  app.use('*', bodyLimit({
    maxSize: MAX_ADMIN_BODY_BYTES,
    onError: (c) => c.json(errorBody(fail('invalid_input', 'The request body is too large.', 'Send a smaller request.')), 413),
  }))
  app.use('*', csrfGuard(deps))

  // What the dashboard needs before anyone is signed in.
  app.get('/state', async (c) => {
    const user = await sessionUser(deps.db, c, deps.now())
    const setup = await needsSetup(deps.db)
    return c.json({
      needsSetup: setup,
      // In the first hour after the first start, the person who deployed claims the gateway with no code.
      setupNeedsCode: setup && !(await openClaimWindow(deps.db, deps.now())),
      signedIn: user !== null,
      ...(user ? { user: publicUser(user) } : {}),
      signIn: { email: true, password: true, emailDelivery: deps.email !== null && deps.emailFrom !== null, oidc: deps.oidc ? Object.keys(deps.oidc) : [] },
    })
  })

  app.post('/setup', async (c) => {
    const body = await readBody(c, z.strictObject({ code: z.string().max(40).optional(), email, name: personName, password: newPassword }))
    if (!(await needsSetup(deps.db))) throw fail('setup_done', 'Setup is already done.', 'Sign in at /admin.')
    const code = body.code?.trim() ?? ''
    if (code === '' ? !(await openClaimWindow(deps.db, deps.now())) : !(await useSetupCode(deps, code))) {
      throw fail('forbidden', code === '' ? 'This gateway was started more than an hour ago, so it needs the setup code.' : 'The setup code is not right, or it has expired.',
        'Read the newest "Setup code" line in the server log. Restart the server for a fresh code.')
    }
    const id = crypto.randomUUID()
    const created = await deps.db.insertInto('users')
      .values({ id, email: normalizeEmail(body.email), name: body.name, role: 'admin', created_at: deps.now(), disabled_at: null, password_hash: await hashPassword(body.password) })
      // Two people claiming in the same moment: only the first insert makes a user while the table is empty.
      .onConflict((oc) => oc.column('email').doNothing()).executeTakeFirst()
    if (Number(created.numInsertedOrUpdatedRows ?? 0) === 0 || (await countUsers(deps)) > 1) {
      await deps.db.deleteFrom('users').where('id', '=', id).execute()
      if (await needsSetup(deps.db)) throw fail('conflict', 'Someone else tried to set up this gateway at the same moment.', 'Try again.')
      throw fail('setup_done', 'Setup is already done.', 'Sign in at /admin.')
    }
    await startSession(deps, c, id)
    await rememberAddress(deps, c.req.header('origin'))
    return c.json({ ok: true, user: { id, email: normalizeEmail(body.email), name: body.name, role: 'admin' } })
  })

  app.post('/signin/password', async (c) => {
    const body = await readBody(c, z.strictObject({ email, password: z.string().min(1).max(MAX_PASSWORD_LENGTH) }))
    const userId = await usePassword(deps, body.email, body.password)
    if (!userId) throw fail('forbidden', 'The email or password is not right.', 'Try again. After 5 wrong tries, wait 10 minutes.')
    await startSession(deps, c, userId)
    await rememberAddress(deps, c.req.header('origin'))
    return c.json({ ok: true })
  })

  app.post('/signin/email', async (c) => {
    const body = await readBody(c, z.strictObject({ email }))
    await sendSigninCode(deps, body.email)
    // The same answer for a known and an unknown email.
    return c.json({ ok: true })
  })

  app.post('/signin/code', async (c) => {
    const body = await readBody(c, z.strictObject({ email, code: z.string().min(1).max(40) }))
    const userId = await useSigninCode(deps, body.email, body.code)
    if (!userId) throw fail('forbidden', 'The code is not right, or it has expired.', 'Ask for a new code and try again. After 5 wrong tries, wait 10 minutes.')
    await startSession(deps, c, userId)
    await rememberAddress(deps, c.req.header('origin'))
    return c.json({ ok: true })
  })

  // The provider for this path, or a 404. Own properties only, so "constructor" is not a provider.
  const oidcFor = (name: string) => {
    if (!deps.oidc || !Object.hasOwn(deps.oidc, name)) throw fail('not_found', 'This sign-in provider is not set up.', 'Use another way to sign in, or ask an admin to set the provider up.')
    return deps.oidc[name]!
  }
  // A fixed code only. Nothing from the provider goes into the redirect.
  const oidcFailed = (c: Context, code: 'not_invited' | 'email_not_verified' | 'state_invalid' | 'provider_error') => c.redirect(`/admin?signin_error=${code}`, 302)

  app.get('/signin/oidc/:provider', async (c) => {
    const provider = oidcFor(c.req.param('provider'))
    const made = await createOidcState(deps, c.req.param('provider'))
    if (!made) return oidcFailed(c, 'provider_error')
    setCookie(c, OIDC_COOKIE, made.browser, {
      httpOnly: true, sameSite: 'Lax', secure: isSecure(deps, c), path: '/admin/api/signin/oidc', maxAge: 600,
    })
    return c.redirect(provider.authUrl(made.state, made.codeVerifier, made.nonce).toString(), 302)
  })

  app.get('/signin/oidc/:provider/callback', async (c) => {
    const name = c.req.param('provider')
    const provider = oidcFor(name)
    const state = c.req.query('state')
    const code = c.req.query('code')
    if (!state) return oidcFailed(c, 'state_invalid')
    // The state is spent first, so a failed attempt cannot be retried with the same state.
    const browser = getCookie(c, OIDC_COOKIE)
    deleteCookie(c, OIDC_COOKIE, { path: '/admin/api/signin/oidc' })
    const stored = await useOidcState(deps, name, state, browser)
    if (!stored) return oidcFailed(c, 'state_invalid')
    if (!code || c.req.query('error')) return oidcFailed(c, 'provider_error')
    let claims
    try {
      claims = await provider.exchange(code, stored.codeVerifier, stored.nonce)
    } catch {
      // Not logged: the message can hold provider text.
      return oidcFailed(c, 'provider_error')
    }
    if (!claims.emailVerified || !claims.email) return oidcFailed(c, 'email_not_verified')
    const userId = await enabledUserIdByEmail(deps.db, claims.email)
    if (!userId) return oidcFailed(c, 'not_invited')
    await startSession(deps, c, userId)
    return c.redirect('/admin', 302)
  })

  app.post('/signout', async (c) => {
    await endSession(deps, c)
    return c.json({ ok: true })
  })

  app.get('/me', requireRole(deps, 'viewer'), async (c) => {
    const user = c.get('user')
    const grant = await deps.db.selectFrom('user_grants').selectAll().where('user_id', '=', user.id).executeTakeFirst()
    const admins = await deps.db.selectFrom('users').select(['name', 'email']).where('role', '=', 'admin').where('disabled_at', 'is', null).orderBy('name').execute()
    return c.json({
      user: publicUser(user),
      grant: grant ? {
        allowedNamespaces: safeList(grant.allowed_namespaces), allowedTiers: grant.allowed_tiers === null ? null : safeList(grant.allowed_tiers), maxTtlHours: grant.max_ttl_hours,
      } : null,
      admins: admins.map(({ name, email }) => ({ name, email })),
    })
  })

  for (const add of extend) add(app)

  app.notFound((c) => c.json(errorBody(fail('not_found', 'No such admin endpoint.', 'Check the path.')), 404))
  return app
}

/** A stored JSON list of strings. A value that cannot be read is an empty list. */
export function safeList(text: string): string[] {
  try {
    const v: unknown = JSON.parse(text)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}
