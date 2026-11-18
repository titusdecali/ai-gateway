// Startup settings read from the environment. Pure, so tests can call it. server.ts is a thin caller.
import type { EmailEnv } from './email/index'

// Same as wrangler's local port, so one URL works in every local setup.
export const DEFAULT_PORT = 8787
// Port of the dev fake provider. Used by src/server.ts and scripts/fake-provider.ts.
export const FAKE_PROVIDER_PORT = 8799

const MIN_PORT = 1
const MAX_PORT = 65535
const DATABASE_URL_FORMS = /^(postgres:\/\/|postgresql:\/\/|sqlite:)/

export type ConfigResult =
  | {
      ok: true; databaseUrl: string; masterKey: string; port: number
      /** Base URL for links in alert emails, without a trailing slash. */
      publicUrl: string | null
      /** The From address of alert emails. */
      emailFrom: string | null
      email: EmailEnv
    }
  | { ok: false; message: string }

// "a@b.c" or "Name <a@b.c>". No comma, angle bracket, or line break inside the address, so one value is one mailbox.
const ADDRESS = '[^\\s<>@,]+@[^\\s<>@,]+\\.[^\\s<>@,]+'
const EMAIL_FROM_FORM = new RegExp(`^(?:${ADDRESS}|[^<>\\r\\n]+<${ADDRESS}>)$`)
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
  return { ok: true, databaseUrl, masterKey, port, publicUrl: emailSettings.publicUrl, emailFrom: emailSettings.emailFrom, email: emailSettings.email }
}
