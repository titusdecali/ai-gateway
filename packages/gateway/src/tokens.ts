import { sql } from 'kysely'
import { AdminInputError } from './catalog/admin'
import { TIERS } from './catalog/tiers'
import { inChunks } from './db/d1'
import type { ActorType, Db } from './db/types'
import { NAMESPACE_PATTERN } from './envelope'
import { fail } from './errors'

export interface NewToken {
  label: string
  actorType: ActorType
  actorId: string
  ownerId?: string | null
  allowedNamespaces: string[]
  allowedTiers?: string[] | null
  allowedModels?: string[] | null
  dailyCapUsd?: number | null
  monthlyCapUsd?: number | null
  expiresAt?: number | null
}

export interface AuthedToken {
  id: string
  actorType: ActorType
  actorId: string
  ownerId: string | null
  allowedNamespaces: string[]
  allowedTiers: string[] | null
  allowedModels: string[] | null
  dailyCapUsd: number | null
  monthlyCapUsd: number | null
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function randomToken(): string {
  // 32 random bytes. A plain SHA-256 is enough for a secret this long; no slow hash needed.
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return 'gw_' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const NAMESPACE_PATTERN_HELP = 'Use "*", a name such as billing, or billing.*.'

/** "*", "name", or "name.*", where name is a valid namespace name. */
export function isValidNamespacePattern(p: string): boolean {
  if (p === '*') return true
  return NAMESPACE_PATTERN.test(p.endsWith('.*') ? p.slice(0, -2) : p)
}

function checkCap(value: number | null | undefined, which: string): void {
  if (value === null || value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new AdminInputError(`The ${which} cap must be a number of 0 or more.`)
}

/** Refuses a token the gateway should not create. Throws AdminInputError with a message for the person. */
export async function validateNewToken(db: Db, t: NewToken, now: number): Promise<void> {
  if (typeof t.label !== 'string' || t.label.trim() === '') throw new AdminInputError('The label must not be empty.')
  if (CONTROL_CHARS.test(t.label)) throw new AdminInputError('The label must not hold control characters.')
  if (t.actorType === 'agent') {
    if (typeof t.actorId !== 'string' || t.actorId.trim() === '') throw new AdminInputError('The agent name must not be empty.')
    if (CONTROL_CHARS.test(t.actorId)) throw new AdminInputError('The agent name must not hold control characters.')
    if (!t.ownerId) throw new AdminInputError('An agent token needs an owner (a human user id).')
    const owner = await db.selectFrom('users').select('id').where('id', '=', t.ownerId).executeTakeFirst()
    if (!owner) throw new AdminInputError(`The owner "${t.ownerId}" is not a user.`)
  } else if (t.ownerId) {
    throw new AdminInputError('A human token has no owner. Leave the owner empty.')
  }
  if (t.expiresAt !== null && t.expiresAt !== undefined && (!Number.isFinite(t.expiresAt) || t.expiresAt <= now)) {
    throw new AdminInputError('The expiry time is in the past.')
  }
  checkCap(t.dailyCapUsd, 'daily')
  checkCap(t.monthlyCapUsd, 'monthly')
  for (const p of t.allowedNamespaces) {
    if (!isValidNamespacePattern(p)) throw new AdminInputError(`The namespace pattern "${p}" is not valid. ${NAMESPACE_PATTERN_HELP}`)
  }
  for (const tier of t.allowedTiers ?? []) {
    if (!(TIERS as readonly string[]).includes(tier)) throw new AdminInputError(`The tier "${tier}" is not known. Use one of: ${TIERS.join(', ')}.`)
  }
  const models = [...new Set(t.allowedModels ?? [])]
  if (models.length > 0) {
    const found = new Set<string>()
    // A list can hold 200 models. D1 binds at most 100 values per statement, so ask in groups.
    for (const ids of inChunks(models)) for (const r of await db.selectFrom('catalog_models').select('id').where('id', 'in', ids).execute()) found.add(r.id)
    const missing = models.find((m) => !found.has(m))
    if (missing !== undefined) throw new AdminInputError(`The model "${missing}" is not in the catalog.`)
  }
}

export async function createToken(db: Db, t: NewToken, now: number): Promise<{ id: string; token: string }> {
  await validateNewToken(db, t, now)
  const id = crypto.randomUUID()
  const token = randomToken()
  await db.insertInto('gateway_tokens').values({
    id, token_hash: await hashToken(token), label: t.label,
    actor_type: t.actorType, actor_id: t.actorId, owner_id: t.actorType === 'agent' ? t.ownerId! : null,
    allowed_namespaces: JSON.stringify(t.allowedNamespaces),
    allowed_tiers: t.allowedTiers ? JSON.stringify(t.allowedTiers) : null,
    allowed_models: t.allowedModels ? JSON.stringify(t.allowedModels) : null,
    daily_cap_usd: t.dailyCapUsd ?? null, monthly_cap_usd: t.monthlyCapUsd ?? null,
    expires_at: t.expiresAt ?? null, revoked_at: null, created_at: now,
  }).execute()
  return { id, token }
}

const INVALID_FIX = 'Send "Authorization: Bearer gw_...". Get a token with `gw token` or from an admin.'

export async function authenticate(db: Db, authorization: string | undefined, now: number): Promise<AuthedToken> {
  const m = /^bearer (gw_[A-Za-z0-9_-]+)$/i.exec(authorization ?? '')
  if (!m) throw fail('token_invalid', 'No valid gateway token in the Authorization header.', INVALID_FIX)
  // The user who answers for a token: the person for a human token, the owner for an agent token.
  // owner_id is set only on agent tokens, so one join finds that user for both kinds.
  const row = await db.selectFrom('gateway_tokens as t')
    .leftJoin('users as u', (join) => join.on(sql<boolean>`u.id = COALESCE(t.owner_id, t.actor_id)`))
    .selectAll('t').select(['u.id as user_id', 'u.disabled_at as user_disabled_at'])
    .where('t.token_hash', '=', await hashToken(m[1]!)).executeTakeFirst()
  if (!row || row.revoked_at !== null) throw fail('token_invalid', 'This gateway token is not known or was revoked.', INVALID_FIX)
  // A token works only while that user exists and is not turned off.
  if (row.user_id === null || row.user_disabled_at !== null) {
    throw fail('token_invalid', 'This gateway token belongs to a user who is turned off or no longer exists.', 'Ask an admin.')
  }
  if (row.expires_at !== null && now >= row.expires_at) {
    throw fail('token_expired', 'This gateway token has expired.', 'Run `gw token` for a new one, or ask an admin.')
  }
  // A scope that cannot be read gives no access.
  const allowedNamespaces = storedList(row.allowed_namespaces)
  const allowedTiers = row.allowed_tiers === null ? null : storedList(row.allowed_tiers)
  const allowedModels = row.allowed_models === null ? null : storedList(row.allowed_models)
  if (allowedNamespaces === null || (row.allowed_tiers !== null && allowedTiers === null) || (row.allowed_models !== null && allowedModels === null)) {
    throw fail('token_invalid', 'The scope stored for this gateway token cannot be read, so the token has no access.', 'Ask an admin to make a new token.')
  }
  return {
    id: row.id, actorType: row.actor_type, actorId: row.actor_id, ownerId: row.owner_id,
    allowedNamespaces, allowedTiers, allowedModels,
    dailyCapUsd: row.daily_cap_usd, monthlyCapUsd: row.monthly_cap_usd,
  }
}

/** A stored JSON list of strings, or null when the text is not one. */
function storedList(text: string): string[] | null {
  try {
    const v: unknown = JSON.parse(text)
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
  } catch { return null }
}

/** "billing.*" allows "billing" and every name under it. "*" allows all. Any other pattern is an exact match. */
export function namespaceAllowed(patterns: string[], namespace: string): boolean {
  return patterns.some((p) => {
    if (p === '*') return true
    if (p.endsWith('.*')) {
      const base = p.slice(0, -2)
      return namespace === base || namespace.startsWith(base + '.')
    }
    return p === namespace
  })
}
