import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { z } from 'zod'
import type { Db, Role, UserRow } from '../db/types'
import { fail } from '../errors'
import type { Deps } from '../pipeline'
import { hashToken } from '../tokens'

// Sign-in sessions for the admin API. A session is a random value in a cookie. Only its hash is stored.

export const SESSION_COOKIE = 'gw_session'
// A working day. A session is not extended, so a stolen cookie stops working the same day.
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000

export type AdminEnv = { Variables: { user: UserRow } }

/** A session sent in the Authorization header starts with this, so it is never mistaken for a gateway token (`gw_`). */
export const HEADER_SESSION_PREFIX = 'gws_'

const RANK: Record<Role, number> = { viewer: 1, engineer: 2, admin: 3 }

/** 32 random bytes as base64url text. Used for session values and OIDC state. */
export function randomValue(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Letters and digits that are not mistaken for each other when read aloud or typed (no 0, O, 1, I, L).
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const CODE_LENGTH = 8

/** A one-time code of 8 characters for sign-in and setup. */
export function randomCode(): string {
  const out: string[] = []
  // Bytes at or above the largest multiple of the alphabet size are thrown away, so each character is equally likely.
  const limit = 256 - (256 % CODE_ALPHABET.length)
  while (out.length < CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2))) {
      if (b < limit && out.length < CODE_LENGTH) out.push(CODE_ALPHABET[b % CODE_ALPHABET.length]!)
    }
  }
  return out.join('')
}

/** What a person typed, as the stored form: no spaces or dashes, capitals. */
export const normalizeCode = (text: string) => text.replace(/[\s-]/g, '').toUpperCase()
export const normalizeEmail = (text: string) => text.trim().toLowerCase()

export const isSecure = (deps: Pick<Deps, 'serverUrl'>, c: Context) => (deps.serverUrl ?? c.req.url).startsWith('https://')

/** Stores a new session for the user and returns its value. Only the hash is kept. */
export async function createSession(deps: Pick<Deps, 'db' | 'now'>, userId: string, prefix = ''): Promise<{ value: string; hash: string; expiresAt: number }> {
  const value = `${prefix}${randomValue()}`
  const now = deps.now()
  const hash = await hashToken(value)
  const expiresAt = now + SESSION_TTL_MS
  await deps.db.insertInto('sessions').values({ id_hash: hash, user_id: userId, created_at: now, expires_at: expiresAt }).execute()
  return { value, hash, expiresAt }
}

/** Creates a session for the user and sets the cookie. */
export async function startSession(deps: Pick<Deps, 'db' | 'now' | 'serverUrl'>, c: Context, userId: string): Promise<void> {
  const { value } = await createSession(deps, userId)
  setCookie(c, SESSION_COOKIE, value, { httpOnly: true, sameSite: 'Lax', secure: isSecure(deps, c), path: '/admin', maxAge: SESSION_TTL_MS / 1000 })
}

export async function endSession(deps: Pick<Deps, 'db'>, c: Context): Promise<void> {
  const value = headerSession(c) ?? getCookie(c, SESSION_COOKIE)
  if (value) await deps.db.deleteFrom('sessions').where('id_hash', '=', await hashToken(value)).execute()
  deleteCookie(c, SESSION_COOKIE, { path: '/admin' })
}

/** The session value in `Authorization: Bearer gws_...`, or null when the request has no such header. */
export function headerSession(c: Context): string | null {
  const m = /^Bearer (gws_\S+)$/.exec(c.req.header('authorization') ?? '')
  return m ? m[1]! : null
}

/**
 * The signed-in user of this request, or null. A disabled user and an expired session give null.
 * A header session wins over a cookie. When the header is there, the cookie is not looked at, so a
 * request that skipped the CSRF check because of the header is never judged by its cookie.
 */
export async function sessionUser(db: Db, c: Context, now: number): Promise<UserRow | null> {
  const value = headerSession(c) ?? getCookie(c, SESSION_COOKIE)
  if (!value) return null
  const session = await db.selectFrom('sessions').select(['user_id', 'expires_at']).where('id_hash', '=', await hashToken(value)).executeTakeFirst()
  if (!session || session.expires_at <= now) return null
  const user = await db.selectFrom('users').selectAll().where('id', '=', session.user_id).executeTakeFirst()
  // The password hash never travels with the signed-in user.
  return user && user.disabled_at === null ? { ...user, password_hash: null } : null
}

/** Route guard. Puts the user in `c.var.user`. No session is 401. A role that is too low is 403. */
export function requireRole(deps: Pick<Deps, 'db' | 'now'>, min: Role): MiddlewareHandler<AdminEnv> {
  return async (c, next) => {
    const user = await sessionUser(deps.db, c, deps.now())
    if (!user) throw fail('not_signed_in', 'You are not signed in.', 'Sign in at /admin.')
    if (RANK[user.role] < RANK[min]) throw fail('forbidden', `This needs the ${min} role.`, 'Ask an admin for access.')
    c.set('user', user)
    await next()
  }
}

/**
 * Guard for requests that change something. A browser cannot add a custom header to a request
 * from another site without a preflight, so the header stops cross-site form posts. The Origin
 * check is a second line of defence.
 */
export function csrfGuard(deps: Pick<Deps, 'serverUrl'>): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return next()
    // A browser cannot add an Authorization header to a request from another site, so a header session is safe without the check.
    if (headerSession(c) !== null) return next()
    const denied = fail('csrf', 'This request was refused.', 'Send the header "x-gw-csrf: 1" from the same site as the gateway.')
    if (c.req.header('x-gw-csrf') !== '1') throw denied
    const origin = c.req.header('origin')
    if (origin !== undefined) {
      let allowed: string
      try { allowed = new URL(deps.serverUrl ?? c.req.url).origin } catch { throw denied }
      if (origin !== allowed) throw denied
    }
    await next()
  }
}

/** Reads a JSON body and checks it against a strict schema. Unknown fields are refused. */
export async function readBody<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  const raw: unknown = await c.req.json().catch(() => undefined)
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue && issue.path.length > 0 ? ` (${issue.path.join('.')})` : ''
    throw fail('invalid_input', `The request body is not valid${where}: ${issue?.message ?? 'bad JSON'}.`, 'Check the field names and types.')
  }
  return parsed.data
}

/** The user as the API returns it. */
export const publicUser = (u: UserRow) => ({ id: u.id, email: u.email, name: u.name, role: u.role })
