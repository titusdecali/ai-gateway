// The "New token" form: what the person types, and the request it becomes.
// An admin makes a token for a person (a human token) or for an agent, with an owner.
// An engineer makes only their own token, inside their grant, through the own-token route.
import type { Role } from './api'
import { t } from './i18n'
import { snippets } from './pages/setup/snippets'

export interface TokenForm {
  actorType: 'human' | 'agent'
  /** A human token: the person's id. An agent token: the agent's name. */
  actorId: string
  /** An agent token: the id of the person who owns it. */
  ownerId: string | null
  label: string
  /** Namespace patterns, as typed: "billing.*, support.chat". */
  namespaces: string
  /** Empty means every tier. */
  tiers: string[]
  /** Model ids as typed. Empty means every model the tiers use. */
  models: string
  /** USD, as typed. Empty means no cap. */
  dailyCap: string
  monthlyCap: string
  /** An option value from `expiryOptions`. */
  expiry: string
}

export interface TokenContext {
  role: Role
  userId: string
  /** An engineer's grant. Null for an admin, and when the grant lists every tier. */
  grantTiers: string[] | null
  /** An engineer's longest token life, in hours. Null for an admin. */
  grantMaxHours: number | null
}

export type TokenRequest =
  | { ok: true; path: '/tokens' | '/tokens/mine'; body: Record<string, unknown> }
  | { ok: false; errors: Partial<Record<'label' | 'namespaces' | 'actorId' | 'ownerId' | 'tiers' | 'dailyCap' | 'monthlyCap', string>> }

/** "a, b\nc" to ["a", "b", "c"]. No empty items, no repeats. */
// The same app name rule the gateway checks: 1 to 5 parts of lowercase letters, digits and dashes, joined by dots.
export const APP_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+){0,4}$/

export function parseList(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean))]
}

/** The apps a token or grant may use, as shown on screen: a bare wildcard reads as "All apps". */
export function namespaceListText(list: string[]): string {
  return list.length === 1 && list[0] === '*' ? t('All apps') : list.join(', ')
}

// Hours for each choice. 1 hour, 8 hours, 1 day, 7 days, 30 days, 90 days.
const LIFETIMES: { hours: number; label: string }[] = [
  { hours: 1, label: '1 hour' }, { hours: 8, label: '8 hours' }, { hours: 24, label: '1 day' },
  { hours: 168, label: '7 days' }, { hours: 720, label: '30 days' }, { hours: 2160, label: '90 days' },
]

export interface ExpiryOption { value: string; label: string }

/** An admin picks a fixed life or none. An engineer picks up to the life the grant allows. */
export function expiryOptions(role: Role, grantMaxHours: number | null): ExpiryOption[] {
  if (role === 'admin') return [...LIFETIMES.map((l) => ({ value: String(l.hours), label: t(l.label) })), { value: 'never', label: t('No expiry') }]
  const max = grantMaxHours ?? 0
  return [
    { value: 'default', label: t('Up to your limit ({max} hours)', { max }) },
    ...LIFETIMES.filter((l) => l.hours <= max).map((l) => ({ value: String(l.hours), label: t(l.label) })),
  ]
}

function parseCap(text: string): { value?: number; error?: string } {
  const s = text.trim()
  if (s === '') return {}
  if (!/^\d+(\.\d+)?$/.test(s)) return { error: t('Use a number in US dollars, such as 5 or 120.50.') }
  return { value: Number(s) }
}

export function buildTokenRequest(f: TokenForm, ctx: TokenContext): TokenRequest {
  const errors: Extract<TokenRequest, { ok: false }>['errors'] = {}
  const own = ctx.role !== 'admin'
  const label = f.label.trim()
  if (!label) errors.label = t('Give the access key a label, so you can tell it from the others.')
  const namespaces = parseList(f.namespaces)
  if (namespaces.length === 0) errors.namespaces = t('Name at least one app, such as billing.* or support.chat.')
  if (!own) {
    if (!f.actorId.trim()) errors.actorId = f.actorType === 'human' ? t('Choose the person this access key is for.') : t('Name the automated app, such as invoice-reader.')
    if (f.actorType === 'agent' && !f.ownerId) errors.ownerId = t("An automated app's access key needs an owner. Choose the person who answers for it.")
  }
  if (own && ctx.grantTiers !== null && f.tiers.length === 0) errors.tiers = t('Your grant limits the model choices. Choose at least one model choice it allows.')
  const daily = parseCap(f.dailyCap)
  const monthly = parseCap(f.monthlyCap)
  if (daily.error) errors.dailyCap = daily.error
  if (monthly.error) errors.monthlyCap = monthly.error
  if (Object.keys(errors).length > 0) return { ok: false, errors }

  const body: Record<string, unknown> = { label }
  if (!own) {
    body.actorType = f.actorType
    body.actorId = f.actorId.trim()
    if (f.actorType === 'agent') body.ownerId = f.ownerId
  }
  body.allowedNamespaces = namespaces
  if (f.tiers.length > 0) body.allowedTiers = f.tiers
  const models = parseList(f.models)
  if (models.length > 0) body.allowedModels = models
  if (daily.value !== undefined) body.dailyCapUsd = daily.value
  if (monthly.value !== undefined) body.monthlyCapUsd = monthly.value
  // "default" (an engineer) and "never" (an admin) send no lifetime: the grant's longest, or none.
  if (f.expiry !== 'default' && f.expiry !== 'never') body.expiresInHours = Number(f.expiry)
  return { ok: true, path: own ? '/tokens/mine' : '/tokens', body }
}

/** Does a namespace pattern allow this name? "*" all, "a.*" a and everything under it, else exact. */
function matches(pattern: string, name: string): boolean {
  if (pattern === '*' || pattern === name) return true
  if (!pattern.endsWith('.*')) return false
  const prefix = pattern.slice(0, -2)
  return name === prefix || name.startsWith(prefix + '.')
}

/** An app for the example call: a registered one the token may use, else one it names, else a stand-in. */
export function pickExampleNamespace(patterns: string[], known: string[]): string {
  const hit = known.find((name) => patterns.some((p) => matches(p, name)))
  if (hit) return hit
  const exact = patterns.find((p) => !p.includes('*'))
  if (exact) return exact
  const first = patterns[0] ?? '*'
  return first === '*' ? 'your-app' : `${first.replace(/\.?\*$/, '')}.your-app`
}

/** The curl line shown once beside a new token. It runs as pasted, when the namespace exists. */
export function tokenExample(o: { origin: string; token: string; namespaces: string[]; known: string[]; tiers: string[] | null }): string {
  return snippets('curl', { origin: o.origin, token: o.token, namespace: pickExampleNamespace(o.namespaces, o.known), tier: o.tiers?.[0] ?? 'fast-cheap' })
}
