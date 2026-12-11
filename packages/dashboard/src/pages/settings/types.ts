// The answer of GET /admin/api/settings. No secret is in it, only the last four characters of saved ones.

export type EmailService = 'resend' | 'postmark'
export type SsoProvider = 'google' | 'microsoft' | 'okta'

export interface AddressInfo { value: string | null; fromServer: boolean }

export interface EmailInfo {
  /** Set by the hosting (RESEND_API_KEY and the like). The page cannot change it. */
  fromServer: boolean
  /** resend, postmark, smtp, ses, or null. */
  sender: string | null
  from: string | null
  /** The service saved on this page, or null. */
  service: EmailService | null
  keyLast4: string | null
  /** A sender and a From address are both there. */
  works: boolean
}

export interface SsoInfo {
  provider: SsoProvider
  fromServer: boolean
  on: boolean
  clientId: string | null
  tenant: string | null
  domain: string | null
  secretLast4: string | null
  /** Where the provider sends people back to. Null until the dashboard address is known. */
  returnAddress: string | null
}

export interface SettingsAnswer {
  retentionDays: number
  minRetentionDays: number
  address: AddressInfo
  email: EmailInfo
  sso: SsoInfo[]
}

export const SENDER_NAME: Record<string, string> = { resend: 'Resend', postmark: 'Postmark', smtp: 'SMTP', ses: 'Amazon SES', cloudflare: 'Cloudflare Email' }
export const SSO_NAME: Record<SsoProvider, string> = { google: 'Google', microsoft: 'Microsoft', okta: 'Okta' }
