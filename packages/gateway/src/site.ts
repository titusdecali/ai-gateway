// What an admin sets on the Settings page: the dashboard address, the email service, and single sign-on.
// A value set on the server (PUBLIC_URL, RESEND_API_KEY, OIDC_GOOGLE_CLIENT_ID, ...) always wins, so a
// gateway set up by its hosting keeps working as before. Must not import anything Node-only: Workers run this.

import { buildOidcClients } from './admin/oidc'
import type { OidcClient } from './admin/oidc-types'
import type { OidcSettings } from './config'
import type { Db } from './db/types'
import type { EmailSender } from './email/index'
import { postmarkSender } from './email/postmark'
import { resendSender } from './email/resend'
import { getSetting, setSetting, type SiteEmailService } from './settings'
import { decryptSecret, encryptSecret, type MasterKey } from './vault'

// A saved change shows on every copy of the gateway within this time. The copy that saved it sees it at once.
const SITE_CACHE_MS = 30_000

export const SSO_PROVIDERS = ['google', 'microsoft', 'okta'] as const
export type SsoProvider = (typeof SSO_PROVIDERS)[number]
export type SiteSecretId = 'email' | `sso.${SsoProvider}`

/** What the server's own settings give. Each part is null or empty when the server does not set it. */
export interface ServerSite {
  publicUrl: string | null
  email: EmailSender | null
  emailFrom: string | null
  oidc: OidcSettings
}

/** The settings in use: the server's, then the saved ones. */
export interface Site {
  publicUrl: string | null
  email: EmailSender | null
  emailFrom: string | null
  oidc: Record<string, OidcClient>
}

type LoadDeps = { db: Db; masterKey: MasterKey; fetch: typeof fetch; now: () => number }

export interface SiteSource {
  server: ServerSite
  /** The request's own database handle is passed in: a Worker must not reuse one request's handle in another. */
  get(deps: LoadDeps): Promise<Site>
  /** Called after an admin saves, so the next get() reads the database again. */
  clear(): void
}

// The secret is bound to its use, so a sealed email key cannot be passed off as a sign-in secret.
const contextOf = (id: SiteSecretId) => ({ id: `site:${id}`, provider: 'site' })

export async function saveSiteSecret(db: Db, mk: MasterKey, id: SiteSecretId, plaintext: string, now: number): Promise<void> {
  const enc = await encryptSecret(mk, plaintext, contextOf(id))
  const row = { ciphertext: enc.ciphertext, wrapped_key: enc.wrapped_key, last4: enc.last4, updated_at: now }
  await db.insertInto('site_secrets').values({ id, ...row }).onConflict((oc) => oc.column('id').doUpdateSet(row)).execute()
}

export async function deleteSiteSecret(db: Db, id: SiteSecretId): Promise<void> {
  await db.deleteFrom('site_secrets').where('id', '=', id).execute()
}

/** The secret, or null when none is saved or it cannot be read (the master key changed). */
export async function readSiteSecret(db: Db, mk: MasterKey, id: SiteSecretId): Promise<string | null> {
  const row = await db.selectFrom('site_secrets').selectAll().where('id', '=', id).executeTakeFirst()
  if (!row) return null
  try {
    return await decryptSecret(mk, { ciphertext: row.ciphertext, wrapped_key: row.wrapped_key, ...contextOf(id) })
  } catch {
    console.warn(`gateway: the saved ${id} secret cannot be read with this master key. Save it again on the Settings page.`)
    return null
  }
}

/** Last four characters of each saved secret, for the Settings page. Never the secret. */
export async function siteSecretHints(db: Db): Promise<Partial<Record<SiteSecretId, string>>> {
  const rows = await db.selectFrom('site_secrets').select(['id', 'last4']).execute()
  return Object.fromEntries(rows.map((r) => [r.id, r.last4]))
}

export function emailSenderFor(service: SiteEmailService, key: string, fetchFn: typeof fetch): EmailSender {
  return service === 'resend' ? resendSender(key, fetchFn) : postmarkSender(key, fetchFn)
}

/** Reads the saved settings and puts the server's own on top. */
export async function loadSite(deps: { db: Db; masterKey: MasterKey; fetch: typeof fetch }, server: ServerSite): Promise<Site> {
  const { db, masterKey } = deps
  const publicUrl = server.publicUrl ?? await getSetting(db, 'site.address')

  let email = server.email
  let emailFrom = server.emailFrom
  if (!email) {
    const saved = await getSetting(db, 'site.email')
    const key = saved ? await readSiteSecret(db, masterKey, 'email') : null
    if (saved && key) { email = emailSenderFor(saved.service, key, deps.fetch); emailFrom = saved.from }
  }

  // Each provider comes from the server or from the page, never half from each.
  const oidc: OidcSettings = { ...server.oidc }
  const sso = await getSetting(db, 'site.sso')
  for (const p of SSO_PROVIDERS) {
    const saved = sso[p]
    if (oidc[p] || !saved) continue
    const clientSecret = await readSiteSecret(db, masterKey, `sso.${p}`)
    if (!clientSecret) continue
    if (p === 'google') oidc.google = { clientId: saved.clientId, clientSecret }
    if (p === 'microsoft' && sso.microsoft) oidc.microsoft = { tenant: sso.microsoft.tenant, clientId: saved.clientId, clientSecret }
    if (p === 'okta' && sso.okta) oidc.okta = { domain: sso.okta.domain, clientId: saved.clientId, clientSecret }
  }
  // The return address after sign-in is built from the dashboard address, so without one no provider works.
  return { publicUrl, email, emailFrom, oidc: publicUrl ? buildOidcClients(oidc, publicUrl) : {} }
}

/** The http(s) origin of a URL, without a trailing slash, or null when it is not one. */
export function originOf(text: string): string | null {
  try {
    const u = new URL(text.trim())
    return /^https?:$/.test(u.protocol) && u.hostname ? u.origin : null
  } catch { return null }
}

/**
 * Saves the address the browser used, the first time someone sets up or signs in, so links in email and
 * single sign-on work without anyone typing it. Only when the server sets none and none is saved.
 * The Origin header has already passed the cross-site check, so it is this gateway's own address.
 */
export async function rememberAddress(deps: { db: Db; now: () => number; serverUrl?: string | null; site?: SiteSource }, origin: string | undefined): Promise<void> {
  if (deps.serverUrl || !origin) return
  const address = originOf(origin)
  if (!address || (await getSetting(deps.db, 'site.address')) !== null) return
  await setSetting(deps.db, 'site.address', address, deps.now())
  deps.site?.clear()
}

/** One per copy of the gateway. Keeps the last finished result for SITE_CACHE_MS, never a pending read. */
export function siteSource(server: ServerSite): SiteSource {
  let cached: { at: number; site: Site } | null = null
  return {
    server,
    async get(deps) {
      const now = deps.now()
      if (cached && now - cached.at < SITE_CACHE_MS) return cached.site
      const site = await loadSite(deps, server)
      cached = { at: now, site }
      return site
    },
    clear() { cached = null },
  }
}
