// Startup settings read from the environment. Pure, so tests can call it. server.ts is a thin caller.
import type { EmailEnv } from './email/index'

// Same as wrangler's local port, so one URL works in every local setup.
export const DEFAULT_PORT = 8787
// Port of the dev fake provider. Used by src/server.ts and scripts/fake-provider.ts (Node only).
// GW_FAKE_PROVIDER_PORT moves it when another local server holds 8799.
export const FAKE_PROVIDER_PORT = Number(globalThis.process?.env?.GW_FAKE_PROVIDER_PORT) || 8799

const MIN_PORT = 1
const MAX_PORT = 65535
// A scheduler secret is guessed over the network, so it must be long. 32 characters is 16 random bytes in hex.
export const MIN_CRON_SECRET_LENGTH = 32
const DATABASE_URL_FORMS = /^(postgres:\/\/|postgresql:\/\/|sqlite:)/

export type OidcSettings = {
  google?: { clientId: string; clientSecret: string }
  microsoft?: { tenant: string; clientId: string; clientSecret: string }
  okta?: { domain: string; clientId: string; clientSecret: string }
}

export type ConfigResult =
  | {
      ok: true; databaseUrl: string; masterKey: string; port: number
      /** Base URL for links in alert emails, without a trailing slash. */
      publicUrl: string | null
      /** The From address of alert emails. */
      emailFrom: string | null
      email: EmailEnv
      /** Sign-in providers whose variables are all set. */
      oidc: OidcSettings
      /** Secret for POST /internal/jobs, for hosts whose scheduler calls the jobs. Null: the route is off. */
      cronSecret: string | null
    }
  | { ok: false; message: string }

// "a@b.c" or "Name <a@b.c>". No comma, angle bracket, or line break inside the address, so one value is one mailbox.
const ADDRESS = '[^\\s<>@,]+@[^\\s<>@,]+\\.[^\\s<>@,]+'
export const EMAIL_FROM_FORM = new RegExp(`^(?:${ADDRESS}|[^<>\\r\\n]+<${ADDRESS}>)$`)
const SMTP_URL_FORMS = /^smtps?:\/\//
// The region becomes part of a host name, so only letters, digits, and hyphens.
const REGION_NAME = /^[a-z0-9-]+$/

/** Empty strings count as unset. */
function set(env: Record<string, string | undefined>, name: string): string | undefined {
  const v = env[name]
  return v ? v : undefined
}

type EmailSettings =
  | { ok: true; publicUrl: string | null; emailFrom: string | null; email: EmailEnv }
  | { ok: false; message: string }

/** Messages never contain a credential, SMTP_URL, or any other value from the environment. */
function readEmailSettings(env: Record<string, string | undefined>): EmailSettings {
  let publicUrl: string | null = null
  const rawUrl = set(env, 'PUBLIC_URL')
  if (rawUrl !== undefined) {
    let parsed: URL | null = null
    try { parsed = new URL(rawUrl) } catch { parsed = null }
    if (!parsed || !/^https?:$/.test(parsed.protocol) || !parsed.hostname || /\s/.test(rawUrl)) {
      return { ok: false, message: 'PUBLIC_URL must be an http:// or https:// URL, for example https://gateway.example.com.' }
    }
    publicUrl = rawUrl.replace(/\/+$/, '')
  }
  const emailFrom = set(env, 'EMAIL_FROM') ?? null
  if (emailFrom !== null && !EMAIL_FROM_FORM.test(emailFrom)) {
    return { ok: false, message: 'EMAIL_FROM must be an address like alerts@example.com or Name <alerts@example.com>.' }
  }
  const email: EmailEnv = {}
  const resendApiKey = set(env, 'RESEND_API_KEY')
  if (resendApiKey) email.resendApiKey = resendApiKey
  const postmarkServerToken = set(env, 'POSTMARK_SERVER_TOKEN')
  if (postmarkServerToken) email.postmarkServerToken = postmarkServerToken
  const smtpUrl = set(env, 'SMTP_URL')
  if (smtpUrl !== undefined) {
    if (!SMTP_URL_FORMS.test(smtpUrl)) return { ok: false, message: 'SMTP_URL must start with smtp:// or smtps://.' }
    email.smtpUrl = smtpUrl
  }
  // AWS keys alone are ignored: a host can have them for other uses. SES_REGION turns SES on.
  const region = set(env, 'SES_REGION')
  if (region !== undefined) {
    if (!REGION_NAME.test(region)) return { ok: false, message: 'SES_REGION must be a region name such as us-east-1.' }
    const accessKeyId = set(env, 'AWS_ACCESS_KEY_ID')
    if (!accessKeyId) return { ok: false, message: 'SES_REGION is set, so AWS_ACCESS_KEY_ID is required.' }
    const secretAccessKey = set(env, 'AWS_SECRET_ACCESS_KEY')
    if (!secretAccessKey) return { ok: false, message: 'SES_REGION is set, so AWS_SECRET_ACCESS_KEY is required.' }
    const sessionToken = set(env, 'AWS_SESSION_TOKEN')
    email.ses = { accessKeyId, secretAccessKey, region, ...(sessionToken ? { sessionToken } : {}) }
  }
  return { ok: true, publicUrl, emailFrom, email }
}

// The domain and tenant become part of a URL, so only host-name characters.
export const HOST_NAME = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/
// These tenants accept accounts from any organization, so their email claim proves nothing.
export const OPEN_MICROSOFT_TENANTS = ['common', 'organizations', 'consumers']

type OidcResult = { ok: true; oidc: OidcSettings } | { ok: false; message: string }

/** All of a provider's variables or none. Messages name variables and never print a value. */
function readOidcSettings(env: Record<string, string | undefined>, publicUrl: string | null): OidcResult {
  const providers = [
    { name: 'Google', key: 'google', vars: ['OIDC_GOOGLE_CLIENT_ID', 'OIDC_GOOGLE_CLIENT_SECRET'] },
    { name: 'Microsoft', key: 'microsoft', vars: ['OIDC_MICROSOFT_TENANT', 'OIDC_MICROSOFT_CLIENT_ID', 'OIDC_MICROSOFT_CLIENT_SECRET'] },
    { name: 'Okta', key: 'okta', vars: ['OIDC_OKTA_DOMAIN', 'OIDC_OKTA_CLIENT_ID', 'OIDC_OKTA_CLIENT_SECRET'] },
  ] as const
  const oidc: OidcSettings = {}
  for (const p of providers) {
    const given = p.vars.filter((v) => set(env, v) !== undefined)
    if (given.length === 0) continue
    const missing = p.vars.filter((v) => set(env, v) === undefined)
    if (missing.length > 0) return { ok: false, message: `${p.name} sign-in needs all of ${p.vars.join(', ')}. Missing: ${missing.join(', ')}.` }
    if (publicUrl === null) return { ok: false, message: `${p.name} sign-in is set, so PUBLIC_URL is required. It builds the redirect address.` }
    const v = (name: string) => set(env, name)!
    if (p.key === 'google') oidc.google = { clientId: v('OIDC_GOOGLE_CLIENT_ID'), clientSecret: v('OIDC_GOOGLE_CLIENT_SECRET') }
    if (p.key === 'microsoft') {
      const tenant = v('OIDC_MICROSOFT_TENANT')
      if (!HOST_NAME.test(tenant)) return { ok: false, message: 'OIDC_MICROSOFT_TENANT must be a tenant ID or a domain such as contoso.onmicrosoft.com.' }
      if (OPEN_MICROSOFT_TENANTS.includes(tenant.toLowerCase())) return { ok: false, message: 'OIDC_MICROSOFT_TENANT must name one tenant, not common, organizations, or consumers.' }
      oidc.microsoft = { tenant, clientId: v('OIDC_MICROSOFT_CLIENT_ID'), clientSecret: v('OIDC_MICROSOFT_CLIENT_SECRET') }
    }
    if (p.key === 'okta') {
      const domain = v('OIDC_OKTA_DOMAIN')
      if (!HOST_NAME.test(domain)) return { ok: false, message: 'OIDC_OKTA_DOMAIN must be a host name such as dev-123.okta.com, with no https:// or path.' }
      oidc.okta = { domain, clientId: v('OIDC_OKTA_CLIENT_ID'), clientSecret: v('OIDC_OKTA_CLIENT_SECRET') }
    }
  }
  return { ok: true, oidc }
}

/** Messages never contain the value of DATABASE_URL or GW_MASTER_KEY. */
export function readConfig(env: Record<string, string | undefined>): ConfigResult {
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) return { ok: false, message: 'Missing environment variable DATABASE_URL. See .env.example.' }
  const masterKey = env.GW_MASTER_KEY
  if (!masterKey) return { ok: false, message: 'Missing environment variable GW_MASTER_KEY. See .env.example.' }
  if (!DATABASE_URL_FORMS.test(databaseUrl)) {
    return { ok: false, message: 'DATABASE_URL must start with postgres://, postgresql://, or sqlite:.' }
  }
  let port = DEFAULT_PORT
  if (env.PORT !== undefined) {
    port = /^\d{1,5}$/.test(env.PORT) ? Number(env.PORT) : Number.NaN
    if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
      return { ok: false, message: `PORT must be a whole number from ${MIN_PORT} to ${MAX_PORT}.` }
    }
  }
  const emailSettings = readEmailSettings(env)
  if (!emailSettings.ok) return emailSettings
  const oidc = readOidcSettings(env, emailSettings.publicUrl)
  if (!oidc.ok) return oidc
  const cronSecret = set(env, 'CRON_SECRET') ?? null
  if (cronSecret !== null && cronSecret.length < MIN_CRON_SECRET_LENGTH) {
    return { ok: false, message: `CRON_SECRET must be at least ${MIN_CRON_SECRET_LENGTH} characters. Make one with: openssl rand -hex 24` }
  }
  return { ok: true, databaseUrl, masterKey, port, publicUrl: emailSettings.publicUrl, emailFrom: emailSettings.emailFrom, email: emailSettings.email, oidc: oidc.oidc, cronSecret }
}
