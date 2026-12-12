// The token grant of one person: which apps and tiers their own tokens may use, and for how long.
// An engineer makes their own tokens inside it. Without one they cannot make a token.
import { t } from './i18n'
import { parseList } from './token-form'

export interface GrantForm { namespaces: string; tiers: string[]; maxHours: string }

export type GrantRequest =
  | { ok: true; body: { allowedNamespaces: string[]; allowedTiers: string[] | null; maxTtlHours: number } }
  | { ok: false; errors: Partial<Record<'namespaces' | 'maxHours', string>> }

/** Hours at most, as the gateway limits them: ten years. */
export const MAX_GRANT_HOURS = 87_600

export function buildGrantRequest(f: GrantForm): GrantRequest {
  const errors: Partial<Record<'namespaces' | 'maxHours', string>> = {}
  const namespaces = parseList(f.namespaces)
  if (namespaces.length === 0) errors.namespaces = t('Name at least one app pattern, such as billing.* or *.')
  const hours = f.maxHours.trim()
  const n = /^\d+$/.test(hours) ? Number(hours) : NaN
  if (!(n >= 1 && n <= MAX_GRANT_HOURS)) errors.maxHours = t('Use a whole number of hours from 1 to {max}.', { max: MAX_GRANT_HOURS })
  if (Object.keys(errors).length > 0) return { ok: false, errors }
  // No tier chosen means every tier: the grant sends null.
  return { ok: true, body: { allowedNamespaces: namespaces, allowedTiers: f.tiers.length > 0 ? f.tiers : null, maxTtlHours: n } }
}

/**
 * The grant an engineer gets when added: every app, every model choice, keys of up to 30 days.
 * An engineer can then make a key at once; an admin narrows it later in the person's panel.
 */
export const DEFAULT_GRANT = { allowedNamespaces: ['*'], allowedTiers: null, maxTtlHours: 720 }

/** "ines.duarte@example.com" becomes "Ines Duarte": a name to start from, which the admin can change. */
export function nameFromEmail(email: string): string {
  const local = email.trim().split('@')[0] ?? ''
  return local.split(/[._+-]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

/** A stable pale tint for a person's initial, from the name and the palette's eight colours. It marks identity. It is not data. */
export function personTint(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360
  return `color-mix(in srgb, var(--cat-${(h % 8) + 1}) 22%, var(--surface))`
}
