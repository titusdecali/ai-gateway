import type { ActorType, Db } from './db/types'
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

export async function createToken(db: Db, t: NewToken, now: number): Promise<{ id: string; token: string }> {
  if (t.actorType === 'agent' && !t.ownerId) throw new Error('An agent token needs an owner (a human user id).')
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
  const m = /^Bearer (gw_[A-Za-z0-9_-]+)$/.exec(authorization ?? '')
  if (!m) throw fail('token_invalid', 'No valid gateway token in the Authorization header.', INVALID_FIX)
  const row = await db.selectFrom('gateway_tokens').selectAll().where('token_hash', '=', await hashToken(m[1]!)).executeTakeFirst()
  if (!row || row.revoked_at !== null) throw fail('token_invalid', 'This gateway token is not known or was revoked.', INVALID_FIX)
  if (row.expires_at !== null && now >= row.expires_at) {
    throw fail('token_expired', 'This gateway token has expired.', 'Run `gw token` for a new one, or ask an admin.')
  }
  return {
    id: row.id, actorType: row.actor_type, actorId: row.actor_id, ownerId: row.owner_id,
    allowedNamespaces: JSON.parse(row.allowed_namespaces),
    allowedTiers: row.allowed_tiers ? JSON.parse(row.allowed_tiers) : null,
    allowedModels: row.allowed_models ? JSON.parse(row.allowed_models) : null,
    dailyCapUsd: row.daily_cap_usd, monthlyCapUsd: row.monthly_cap_usd,
  }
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
