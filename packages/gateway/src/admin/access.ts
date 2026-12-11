import { PostgresAdapter } from 'kysely'
import { sql } from 'kysely'
import { AdminInputError } from '../catalog/admin'
import { TIERS } from '../catalog/tiers'
import { inChunks, isD1 } from '../db/d1'
import type { Db, ProviderKeyRow, Role, TokenRow, UserRow } from '../db/types'
import { NAMESPACE_PATTERN } from '../envelope'
import { fail } from '../errors'
import type { Deps } from '../pipeline'
import { isReservedNamespace } from '../rules/admin'
import { COUNTED_STATUSES, windowStart } from '../spend'
import { createToken, isValidNamespacePattern, namespaceAllowed, type NewToken } from '../tokens'
import { encryptSecret, type MasterKey } from '../vault'
import { safeList } from './app'

// Reads and writes for the keys, namespaces, users, grants, and tokens screens. Routes stay thin.

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
// Namespace pages show the calls and spend of this long a window.
const NAMESPACE_STATS_DAYS = 30
/** True when the database is Postgres. Used where the two databases need different SQL. */
const isPostgres = (db: Db) => db.getExecutor().adapter instanceof PostgresAdapter

export const DEFAULT_PAGE_SIZE = 50
export const MAX_PAGE_SIZE = 200

// ---------------------------------------------------------------- paging

export interface Page<T> { items: T[]; nextCursor: string | null }

/** `limit` and `cursor` from the query string. The limit is 1 to 200, default 50. */
export function readPage(limitText: string | undefined, cursor: string | undefined): { limit: number; cursor: string | undefined } {
  let limit = DEFAULT_PAGE_SIZE
  if (limitText !== undefined) {
    limit = Number(limitText)
    if (!/^\d+$/.test(limitText) || limit < 1 || limit > MAX_PAGE_SIZE) throw new AdminInputError(`The limit must be a whole number from 1 to ${MAX_PAGE_SIZE}.`)
  }
  return { limit, cursor: cursor || undefined }
}

// Newest first. The cursor is the created_at and id of the last row sent.
const encodeCursor = (createdAt: number, id: string) => btoa(JSON.stringify([createdAt, id])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
function decodeCursor(text: string): [number, string] {
  try {
    const v: unknown = JSON.parse(atob(text.replace(/-/g, '+').replace(/_/g, '/')))
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && Number.isFinite(v[0]) && typeof v[1] === 'string') return [v[0], v[1]]
  } catch { /* falls through to the error below */ }
  throw new AdminInputError('The cursor is not valid. Use the nextCursor value from the last page.')
}

/** Cuts the extra row that tells whether another page exists. */
function toPage<T extends { created_at: number; id: string }, P>(rows: T[], limit: number, shape: (r: T) => P): Page<P> {
  const items = rows.slice(0, limit)
  const last = items[items.length - 1]
  return { items: items.map(shape), nextCursor: rows.length > limit && last ? encodeCursor(last.created_at, last.id) : null }
}

// ---------------------------------------------------------------- provider keys

const publicKey = (k: Omit<ProviderKeyRow, 'ciphertext' | 'wrapped_key'>) => ({
  id: k.id, provider: k.provider, label: k.label, last4: k.last4, status: k.status, drain_until: k.drain_until, created_at: k.created_at,
})
const KEY_COLUMNS = ['id', 'provider', 'label', 'last4', 'status', 'drain_until', 'created_at'] as const

export async function listKeys(db: Db, p: { limit: number; cursor?: string }): Promise<Page<ReturnType<typeof publicKey>>> {
  let q = db.selectFrom('provider_keys').select(KEY_COLUMNS)
  if (p.cursor) {
    const [t, id] = decodeCursor(p.cursor)
    q = q.where((eb) => eb.or([eb('created_at', '<', t), eb.and([eb('created_at', '=', t), eb('id', '<', id)])]))
  }
  return toPage(await q.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(p.limit + 1).execute(), p.limit, publicKey)
}

async function requireKey(db: Db, id: string) {
  const key = await db.selectFrom('provider_keys').select(KEY_COLUMNS).where('id', '=', id).executeTakeFirst()
  if (!key) throw fail('not_found', 'No such provider key.', 'List the keys and use one of the ids.')
  return key
}

/** Clears the cached data key of a key row, when the master key keeps one. */
async function forgetWrapped(db: Db, id: string, mk?: Pick<MasterKey, 'forget'>): Promise<void> {
  if (!mk?.forget) return
  const row = await db.selectFrom('provider_keys').select('wrapped_key').where('id', '=', id).executeTakeFirst()
  if (row) mk.forget(row.wrapped_key)
}

/** Encrypts the secret and stores it. Returns the key without the secret. */
export async function createKey(deps: Deps, input: { provider: string; label: string; secret: string }) {
  // deps.providers, not the fixed list, so the dev fake provider can hold a key too.
  if (!Object.hasOwn(deps.providers, input.provider)) {
    throw new AdminInputError(`The provider "${input.provider}" is not known. Use one of: ${Object.keys(deps.providers).join(', ')}.`)
  }
  const same = await deps.db.selectFrom('provider_keys').select('id').where('provider', '=', input.provider).where('label', '=', input.label).executeTakeFirst()
  if (same) throw fail('conflict', `A ${input.provider} key with the label "${input.label}" exists.`, 'Pick another label.')
  const id = crypto.randomUUID()
  // The row id and provider are bound to the secret, so it cannot be copied into another row.
  const enc = await encryptSecret(deps.masterKey, input.secret, { id, provider: input.provider })
  const now = deps.now()
  await deps.db.insertInto('provider_keys').values({ id, provider: input.provider, label: input.label, ...enc, status: 'active', drain_until: null, created_at: now }).execute()
  return publicKey({ id, provider: input.provider, label: input.label, last4: enc.last4, status: 'active', drain_until: null, created_at: now })
}

/** The key keeps working for `hours`, then routing stops using it. A newer active key is preferred meanwhile. */
export async function drainKey(db: Db, id: string, hours: number, now: number) {
  const key = await requireKey(db, id)
  if (key.status === 'retired') throw fail('conflict', 'This key is retired.', 'Add a new key instead.')
  const drainUntil = now + hours * HOUR_MS
  await db.updateTable('provider_keys').set({ status: 'draining', drain_until: drainUntil }).where('id', '=', id).execute()
  return publicKey({ ...key, status: 'draining', drain_until: drainUntil })
}

export async function retireKey(db: Db, id: string, mk?: Pick<MasterKey, 'forget'>) {
  const key = await requireKey(db, id)
  await forgetWrapped(db, id, mk)
  await db.updateTable('provider_keys').set({ status: 'retired' }).where('id', '=', id).execute()
  return publicKey({ ...key, status: 'retired' })
}

export async function deleteKey(db: Db, id: string, mk?: Pick<MasterKey, 'forget'>): Promise<void> {
  const key = await requireKey(db, id)
  await forgetWrapped(db, id, mk)
  if (key.status !== 'retired') throw fail('conflict', 'Only a retired key can be deleted.', 'Retire the key first. Drain it first if calls still use it.')
  await db.deleteFrom('provider_keys').where('id', '=', id).where('status', '=', 'retired').execute()
}

// ---------------------------------------------------------------- namespaces

interface NamespaceOut { name: string; created_at: number; log_text: boolean; text_retention_days: number | null }
const publicNamespace = (n: { name: string; created_at: number; log_text: number; text_retention_days: number | null }): NamespaceOut => ({
  name: n.name, created_at: n.created_at, log_text: n.log_text === 1, text_retention_days: n.text_retention_days,
})

// A `from` older than this is refused (round 12 finding 2). This stands in for the gateway's log
// retention, which is a per-gateway setting (logs.retention_days, up to 3650): reading it here would
// add a query to every /namespaces call just to re-derive a bound this flat cap already gives.
const MAX_FROM_AGE_MS = 400 * DAY_MS

/**
 * The optional `?from=` query value, in ms. Undefined when not sent, so the caller falls back to
 * the default 30-day window. Throws on a value that is not a whole number of ms, is in the future,
 * or reaches back further than MAX_FROM_AGE_MS: the same choice reports.ts's timeParam makes for
 * "from" and "to" on the Overview and Logs pages, so a bad value is a clear error rather than a
 * silently different window than the one the caller asked for.
 */
export function readNamespacesFrom(raw: string | undefined, now: number): number | undefined {
  if (raw === undefined || raw === '') return undefined
  if (!/^\d{1,16}$/.test(raw)) throw new AdminInputError('"from" must be a time in milliseconds.')
  const from = Number(raw)
  if (!Number.isFinite(from)) throw new AdminInputError('"from" must be a time in milliseconds.')
  if (from > now) throw new AdminInputError('"from" must not be in the future.')
  if (from < now - MAX_FROM_AGE_MS) throw new AdminInputError(`"from" must be within the last ${MAX_FROM_AGE_MS / DAY_MS} days.`)
  return from
}

/**
 * Namespaces by name, each with its calls and spend from `p.from` through now, counting only
 * COUNTED_STATUSES (a rejected call never reached a provider, so it is not a call or spend, same
 * as Overview's totals). When `p.from` is left out, the window is the last 30 days: the start of
 * today (UTC) minus 29 days, through now, the same window Overview's "Last 30 days" preset uses by
 * default, not a rolling 30 * 24 hours, so the two pages agree.
 */
export async function listNamespaces(db: Db, now: number, p: { limit: number; cursor?: string; from?: number }): Promise<Page<NamespaceOut & { calls: number; spend_usd: number }> > {
  let q = db.selectFrom('namespaces').selectAll()
  if (p.cursor) q = q.where('name', '>', p.cursor)
  const rows = await q.orderBy('name').limit(p.limit + 1).execute()
  const shown = rows.slice(0, p.limit)
  const stats = new Map<string, { calls: number; spend: number }>()
  const from = p.from ?? windowStart(now, 'day') - (NAMESPACE_STATS_DAYS - 1) * DAY_MS
  // D1 binds at most 100 values per statement, so the names go in chunks.
  for (const names of inChunks(shown.map((n) => n.name))) {
    const sums = await db.selectFrom('call_logs')
      .select(['namespace', sql<number>`COUNT(*)`.as('calls'), sql<number>`COALESCE(SUM(cost_usd), 0)`.as('spend')])
      .where('namespace', 'in', names).where('time', '>=', from)
      .where('status', 'in', COUNTED_STATUSES as ('ok' | 'failed' | 'aborted')[])
      .groupBy('namespace').execute()
    for (const s of sums) if (s.namespace !== null) stats.set(s.namespace, { calls: Number(s.calls), spend: Number(s.spend) })
  }
  return {
    items: shown.map((n) => ({ ...publicNamespace(n), calls: stats.get(n.name)?.calls ?? 0, spend_usd: stats.get(n.name)?.spend ?? 0 })),
    nextCursor: rows.length > p.limit && shown.length > 0 ? shown[shown.length - 1]!.name : null,
  }
}

export async function createNamespace(db: Db, name: string, now: number): Promise<NamespaceOut> {
  if (!NAMESPACE_PATTERN.test(name)) throw new AdminInputError('The name must be lowercase letters, digits, and dashes, with up to 5 parts joined by dots, such as billing.invoices.')
  if (isReservedNamespace(name)) throw new AdminInputError('Namespaces under "gateway" are reserved.')
  if (await db.selectFrom('namespaces').select('name').where('name', '=', name).executeTakeFirst()) {
    throw fail('conflict', `The namespace "${name}" exists.`, 'Use the existing namespace.')
  }
  const row = { name, created_at: now, log_text: 0, text_retention_days: null }
  await db.insertInto('namespaces').values(row).execute()
  return publicNamespace(row)
}

export async function updateNamespace(db: Db, name: string, patch: { log_text?: boolean; text_retention_days?: number | null }): Promise<NamespaceOut> {
  const set: { log_text?: number; text_retention_days?: number | null } = {}
  if (patch.log_text !== undefined) set.log_text = patch.log_text ? 1 : 0
  if (patch.text_retention_days !== undefined) set.text_retention_days = patch.text_retention_days
  if (Object.keys(set).length === 0) throw new AdminInputError('Send log_text, text_retention_days, or both.')
  const res = await db.updateTable('namespaces').set(set).where('name', '=', name).executeTakeFirst()
  if (Number(res.numUpdatedRows) === 0) throw fail('not_found', `No namespace "${name}".`, 'List the namespaces and use one of the names.')
  return publicNamespace(await db.selectFrom('namespaces').selectAll().where('name', '=', name).executeTakeFirstOrThrow())
}

export async function deleteNamespace(db: Db, name: string): Promise<void> {
  const ns = await db.selectFrom('namespaces').select('name').where('name', '=', name).executeTakeFirst()
  if (!ns) throw fail('not_found', `No namespace "${name}".`, 'List the namespaces and use one of the names.')
  const [tiers, rules, alerts] = await Promise.all([
    db.selectFrom('tier_settings').select('tier').where('namespace', '=', name).orderBy('tier').execute(),
    db.selectFrom('rules').select('name').where('scope_namespace', '=', name).orderBy('name').execute(),
    db.selectFrom('alert_rules').select('name').where('scope_type', '=', 'namespace').where('scope_value', '=', name).orderBy('name').execute(),
  ])
  const uses: string[] = []
  if (tiers.length > 0) uses.push(`tier settings for ${tiers.map((t) => t.tier).join(', ')}`)
  if (rules.length > 0) uses.push(`rules ${rules.map((r) => `"${r.name}"`).join(', ')}`)
  if (alerts.length > 0) uses.push(`alert rules ${alerts.map((a) => `"${a.name}"`).join(', ')}`)
  if (uses.length > 0) throw fail('conflict', `The namespace "${name}" is still named by ${uses.join('; ')}.`, 'Change or delete those first, then delete the namespace.')
  await db.deleteFrom('namespaces').where('name', '=', name).execute()
}

// ---------------------------------------------------------------- users and grants

const publicUserRow = (u: UserRow) => ({ id: u.id, email: u.email, name: u.name, role: u.role, created_at: u.created_at, disabled: u.disabled_at !== null })

export async function listUsers(db: Db, p: { limit: number; cursor?: string }) {
  let q = db.selectFrom('users').selectAll()
  if (p.cursor) {
    const [t, id] = decodeCursor(p.cursor)
    q = q.where((eb) => eb.or([eb('created_at', '<', t), eb.and([eb('created_at', '=', t), eb('id', '<', id)])]))
  }
  return toPage(await q.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(p.limit + 1).execute(), p.limit, publicUserRow)
}

export async function createUser(db: Db, input: { email: string; name: string; role: Role }, now: number) {
  if (await db.selectFrom('users').select('id').where('email', '=', input.email).executeTakeFirst()) {
    throw fail('conflict', `A user with the email ${input.email} exists.`, 'Edit that user instead.')
  }
  const row: UserRow = { id: crypto.randomUUID(), email: input.email, name: input.name, role: input.role, created_at: now, disabled_at: null, password_hash: null }
  await db.insertInto('users').values(row).execute()
  return publicUserRow(row)
}

export async function updateUser(db: Db, id: string, patch: { name?: string; role?: Role; disabled?: boolean }, now: number) {
  const user = await db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst()
  if (!user) throw fail('not_found', 'No such user.', 'List the users and use one of the ids.')
  const set: { name?: string; role?: Role; disabled_at?: number | null } = {}
  if (patch.name !== undefined) set.name = patch.name
  if (patch.role !== undefined) set.role = patch.role
  if (patch.disabled !== undefined) set.disabled_at = patch.disabled ? (user.disabled_at ?? now) : null
  if (Object.keys(set).length === 0) throw new AdminInputError('Send name, role, disabled, or a mix.')
  const isActiveAdmin = user.role === 'admin' && user.disabled_at === null
  const staysActiveAdmin = (set.role ?? user.role) === 'admin' && (set.disabled_at === undefined ? user.disabled_at === null : set.disabled_at === null)
  // D1 has no interactive transactions. The guarded UPDATE below is one statement, so it is atomic by itself.
  // Only the session cleanup after it runs apart, and it is safe to run twice.
  const inTransaction = <T,>(run: (trx: Db) => Promise<T>) => (isD1(db) ? run(db) : db.transaction().execute(run))
  await inTransaction(async (trx) => {
    // Postgres runs writes side by side. Locking the active admin rows first makes two requests that
    // each remove the other admin wait for each other. SQLite runs one write at a time and has no such lock.
    if (isPostgres(db)) await trx.selectFrom('users').select('id').where('role', '=', 'admin').where('disabled_at', 'is', null).forUpdate().execute()
    let q = trx.updateTable('users').set(set).where('id', '=', id)
    if (isActiveAdmin && !staysActiveAdmin) {
      q = q.where((eb) => eb.exists(eb.selectFrom('users').select('id').where('role', '=', 'admin').where('disabled_at', 'is', null).where('id', '!=', id)))
    }
    const res = await q.executeTakeFirst()
    if (Number(res.numUpdatedRows) === 0) {
      throw fail('conflict', 'This is the last active admin. The gateway needs one.', 'Make another user an admin first.')
    }
    // A user who is turned off, or whose role changed, signs in again. Old sessions must not carry the old rights.
    if (set.disabled_at !== undefined || (set.role !== undefined && set.role !== user.role)) {
      await trx.deleteFrom('sessions').where('user_id', '=', id).execute()
    }
  })
  return publicUserRow(await db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow())
}

/** The grant of one user, or null when none was set. The dashboard's grant editor reads it. */
export async function getGrant(db: Db, userId: string) {
  if (!(await db.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst())) throw fail('not_found', 'No such user.', 'List the users and use one of the ids.')
  const g = await db.selectFrom('user_grants').selectAll().where('user_id', '=', userId).executeTakeFirst()
  if (!g) return { grant: null }
  return { grant: { userId, allowedNamespaces: safeList(g.allowed_namespaces), allowedTiers: g.allowed_tiers === null ? null : safeList(g.allowed_tiers), maxTtlHours: g.max_ttl_hours } }
}

export interface GrantInput { allowedNamespaces: string[]; allowedTiers: string[] | null; maxTtlHours: number }

export async function setGrant(db: Db, userId: string, g: GrantInput, now: number) {
  if (!(await db.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst())) throw fail('not_found', 'No such user.', 'List the users and use one of the ids.')
  for (const p of g.allowedNamespaces) {
    if (!isValidNamespacePattern(p)) throw new AdminInputError(`The namespace pattern "${p}" is not valid. Use "*", a name such as billing, or billing.*.`)
  }
  for (const t of g.allowedTiers ?? []) {
    if (!(TIERS as readonly string[]).includes(t)) throw new AdminInputError(`The tier "${t}" is not known. Use one of: ${TIERS.join(', ')}.`)
  }
  const values = {
    allowed_namespaces: JSON.stringify(g.allowedNamespaces), allowed_tiers: g.allowedTiers ? JSON.stringify(g.allowedTiers) : null,
    max_ttl_hours: g.maxTtlHours, updated_at: now,
  }
  await db.insertInto('user_grants').values({ user_id: userId, ...values }).onConflict((oc) => oc.column('user_id').doUpdateSet(values)).execute()
  return { userId, allowedNamespaces: g.allowedNamespaces, allowedTiers: g.allowedTiers, maxTtlHours: g.maxTtlHours }
}

// ---------------------------------------------------------------- tokens

type TokenPublicRow = Omit<TokenRow, 'token_hash'>
const publicToken = (t: TokenPublicRow) => ({
  id: t.id, label: t.label, actor_type: t.actor_type, actor_id: t.actor_id, owner_id: t.owner_id,
  allowed_namespaces: safeList(t.allowed_namespaces),
  allowed_tiers: t.allowed_tiers === null ? null : safeList(t.allowed_tiers),
  allowed_models: t.allowed_models === null ? null : safeList(t.allowed_models),
  daily_cap_usd: t.daily_cap_usd, monthly_cap_usd: t.monthly_cap_usd,
  expires_at: t.expires_at, revoked_at: t.revoked_at, created_at: t.created_at,
})
// Never the token hash.
const TOKEN_COLUMNS = ['id', 'label', 'actor_type', 'actor_id', 'owner_id', 'allowed_namespaces', 'allowed_tiers', 'allowed_models', 'daily_cap_usd', 'monthly_cap_usd', 'expires_at', 'revoked_at', 'created_at'] as const

/** All tokens for an admin. For anyone else, the tokens they hold and the agent tokens they own. */
export async function listTokens(db: Db, viewer: UserRow, p: { limit: number; cursor?: string }) {
  let q = db.selectFrom('gateway_tokens').select(TOKEN_COLUMNS)
  if (viewer.role !== 'admin') {
    q = q.where((eb) => eb.or([eb.and([eb('actor_type', '=', 'human'), eb('actor_id', '=', viewer.id)]), eb('owner_id', '=', viewer.id)]))
  }
  if (p.cursor) {
    const [t, id] = decodeCursor(p.cursor)
    q = q.where((eb) => eb.or([eb('created_at', '<', t), eb.and([eb('created_at', '=', t), eb('id', '<', id)])]))
  }
  return toPage(await q.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(p.limit + 1).execute(), p.limit, publicToken)
}

// Longest lifetime an admin can ask for in one request. Ten years; "no expiry" is for leaving the field out.
export const MAX_TOKEN_HOURS = 87_600

export interface TokenRequest extends Omit<NewToken, 'expiresAt'> { expiresInHours?: number }

async function makeToken(deps: Deps, t: NewToken) {
  const { id, token } = await createToken(deps.db, t, deps.now())
  const row = await deps.db.selectFrom('gateway_tokens').select(TOKEN_COLUMNS).where('id', '=', id).executeTakeFirstOrThrow()
  // The only response that holds the token value.
  return { ...publicToken(row), token }
}

/** An admin makes a token for any actor. */
export async function createAdminToken(deps: Deps, input: TokenRequest) {
  const { expiresInHours, ...rest } = input
  if (rest.actorType === 'human') {
    const user = await deps.db.selectFrom('users').select('id').where('id', '=', rest.actorId).executeTakeFirst()
    if (!user) throw new AdminInputError(`The user "${rest.actorId}" does not exist. A human token needs a user id as its actor.`)
  }
  return makeToken(deps, { ...rest, expiresAt: expiresInHours === undefined ? null : deps.now() + Math.round(expiresInHours * HOUR_MS) })
}

/** Is `requested` allowed by the grant's patterns? A "name.*" request needs a grant that covers all of name.* */
function patternCovered(grant: string[], requested: string): boolean {
  if (requested === '*') return grant.includes('*')
  if (!requested.endsWith('.*')) return namespaceAllowed(grant, requested)
  const base = requested.slice(0, -2)
  return grant.some((g) => {
    if (g === '*') return true
    if (!g.endsWith('.*')) return false
    const gb = g.slice(0, -2)
    return base === gb || base.startsWith(gb + '.')
  })
}

/** A person makes a human token for themselves, inside their grant. */
export async function createOwnToken(deps: Deps, user: UserRow, input: Omit<TokenRequest, 'actorType' | 'actorId' | 'ownerId'>) {
  const grant = await deps.db.selectFrom('user_grants').selectAll().where('user_id', '=', user.id).executeTakeFirst()
  if (!grant) throw fail('forbidden', 'You have no token grant.', 'Ask an admin to set which namespaces you may use.')
  for (const p of input.allowedNamespaces) {
    if (!isValidNamespacePattern(p)) throw new AdminInputError(`The namespace pattern "${p}" is not valid. Use "*", a name such as billing, or billing.*.`)
    if (!patternCovered(safeList(grant.allowed_namespaces), p)) {
      throw fail('forbidden', `Your grant does not cover the namespace "${p}".`, `You may use: ${safeList(grant.allowed_namespaces).join(', ') || 'none'}.`)
    }
  }
  if (grant.allowed_tiers !== null) {
    const allowed = safeList(grant.allowed_tiers)
    if (input.allowedTiers == null) throw fail('forbidden', 'Your grant limits the tiers, so the token must list its tiers.', `You may use: ${allowed.join(', ') || 'none'}.`)
    const bad = input.allowedTiers.find((t) => !allowed.includes(t))
    if (bad !== undefined) throw fail('forbidden', `Your grant does not cover the tier "${bad}".`, `You may use: ${allowed.join(', ') || 'none'}.`)
  }
  if (input.expiresInHours !== undefined && input.expiresInHours > grant.max_ttl_hours) {
    throw fail('forbidden', `A token may last at most ${grant.max_ttl_hours} hours for you.`, `Ask for ${grant.max_ttl_hours} hours or fewer.`)
  }
  const { expiresInHours, ...rest } = input
  // Round: a lifetime such as 7 minutes is a fraction of an hour, and the column holds whole milliseconds.
  const lifetimeMs = Math.round((expiresInHours ?? grant.max_ttl_hours) * HOUR_MS)
  return makeToken(deps, { ...rest, actorType: 'human', actorId: user.id, ownerId: null, expiresAt: deps.now() + lifetimeMs })
}

/** An admin may revoke any token. Anyone else, only a token they hold or own. Revoking twice keeps the first time. */
export async function revokeToken(db: Db, user: UserRow, id: string, now: number) {
  const row = await db.selectFrom('gateway_tokens').select(TOKEN_COLUMNS).where('id', '=', id).executeTakeFirst()
  if (!row) throw fail('not_found', 'No such token.', 'List the tokens and use one of the ids.')
  const mine = (row.actor_type === 'human' && row.actor_id === user.id) || row.owner_id === user.id
  if (user.role !== 'admin' && !mine) throw fail('forbidden', 'This token is not yours.', 'Ask an admin to revoke it.')
  await db.updateTable('gateway_tokens').set({ revoked_at: now }).where('id', '=', id).where('revoked_at', 'is', null).execute()
  return publicToken({ ...row, revoked_at: row.revoked_at ?? now })
}
