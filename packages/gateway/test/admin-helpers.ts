import { requireRole } from '../src/admin/session'
import type { AdminApp } from '../src/admin/app'
import { createApp } from '../src/app'
import type { Role } from '../src/db/types'
import type { Deps } from '../src/pipeline'
import { withEmail } from './helpers'

type Sent = { text: string; to: string[]; subject: string; from: string; html: string }[]
const sentBox = new WeakMap<Deps, Sent>()

/** Gives deps a fake email sender and a From address, once. Returns the list of sent messages. */
export function mailbox(deps: Deps): Sent {
  let sent = sentBox.get(deps)
  if (!sent) {
    sent = withEmail(deps).sent
    deps.emailFrom = 'gateway@example.com'
    sentBox.set(deps, sent)
  }
  return sent
}

/** The sign-in code inside an email text. */
export const codeIn = (text: string) => /code is ([A-Z0-9-]+)/.exec(text)![1]!

/** Two routes used only by tests, to check the role guard. */
const testRoutes = (deps: Deps) => (a: AdminApp) => {
  a.get('/test/admin-only', requireRole(deps, 'admin'), (c) => c.json({ ok: true, id: c.get('user').id }))
  a.get('/test/engineer', requireRole(deps, 'engineer'), (c) => c.json({ ok: true }))
}

/** A tiny browser: keeps the session cookie between requests and adds the CSRF header to writes. */
export function client(deps: Deps, opts: { csrf?: boolean; origin?: string; adminRoutes?: ((app: AdminApp) => void)[] } = {}) {
  const app = createApp(deps, { adminRoutes: [testRoutes(deps), ...(opts.adminRoutes ?? [])] })
  // A small cookie jar: name -> value. The session cookie and the single sign-on cookie both live here.
  const jar = new Map<string, string>()
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  const send = async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {}
    if (jar.size > 0) headers.cookie = cookieHeader()
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (method !== 'GET' && opts.csrf !== false) headers['x-gw-csrf'] = '1'
    if (opts.origin) headers.origin = opts.origin
    const res = await app.request(`/admin/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    for (const set of res.headers.getSetCookie()) {
      const pair = set.split(';')[0]!
      const at = pair.indexOf('=')
      const name = pair.slice(0, at)
      const value = pair.slice(at + 1)
      if (value === '') jar.delete(name); else jar.set(name, value)
    }
    return res
  }
  return {
    get: (p: string) => send('GET', p), post: (p: string, b?: unknown) => send('POST', p, b ?? {}),
    put: (p: string, b: unknown) => send('PUT', p, b), patch: (p: string, b: unknown) => send('PATCH', p, b), del: (p: string) => send('DELETE', p),
    /** The session cookie as `gw_session=<value>`, or '' when signed out. */
    cookie: () => (jar.has('gw_session') ? `gw_session=${jar.get('gw_session')}` : ''),
    /** Replaces the jar with one cookie given as `name=value`. An empty string clears it. */
    setCookie: (v: string) => { jar.clear(); if (v) jar.set(v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)) },
    clearCookie: (name: string) => { jar.delete(name) },
  }
}
export type Client = ReturnType<typeof client>

/** Signs a user in through the email code flow and returns the client. */
export async function signedIn(deps: Deps, email = 'ada@example.com', opts: Parameters<typeof client>[1] = {}): Promise<Client> {
  const sent = mailbox(deps)
  await client(deps).post('/signin/email', { email })
  const c = client(deps, opts)
  const res = await c.post('/signin/code', { email, code: codeIn(sent[sent.length - 1]!.text) })
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status}`)
  return c
}

export async function addUser(deps: Deps, id: string, role: Role, email = `${id}@example.com`) {
  await deps.db.insertInto('users').values({ id, email, name: id, role, created_at: deps.now() }).execute()
}
