import { DEFAULT_THRESHOLDS, type Thresholds } from './catalog/tiers'
import type { Db } from './db/types'
import type { JudgeSettings } from './rules/types'

export interface SyncProviderReport { ok: boolean; added: number; updated: number; retired: number; error?: string }
export interface SyncReport {
  time: number
  providers: Record<string, SyncProviderReport>
  scoreFeed: { ok: boolean; matched: number; error?: string } | null
}

/** Every key the settings table may hold, with the type of its value. */
export interface SettingValues {
  'tiers.thresholds': Thresholds
  /** Provider id -> true when new models from it become active without an admin. */
  'catalog.auto_approve': Record<string, boolean>
  'scores.feed': 'off' | 'openrouter-benchmarks'
  'catalog.last_sync': SyncReport | null
  /** Unusual-usage alerts: spend over `multiplier` times the usual for that hour, and over `floorUsd`. */
  'alerts.unusual': { enabled: boolean; multiplier: number; floorUsd: number }
  /** Call logs older than this many days are deleted by the daily job. */
  'logs.retention_days': number
  /** The rule block is off until an admin turns it on. */
  'rules.enabled': boolean
  'rules.judge': JudgeSettings
  /** The written report and the questions on the Overview page. Off until an admin turns it on: it costs money and sends usage numbers and names to a provider. `model` null means the tier `fast-smart`. */
  'insights': { enabled: boolean; model: string | null }
  /** The dashboard's address, for links in email and the sign-in return address. PUBLIC_URL wins over it. */
  'site.address': string | null
  /** The email service an admin chose on the Settings page. Its key is in site_secrets as "email". */
  'site.email': { service: SiteEmailService; from: string } | null
  /** Sign-in providers an admin set up on the Settings page. Each secret is in site_secrets as "sso.<provider>". */
  'site.sso': SiteSso
}

export type SiteEmailService = 'resend' | 'postmark'
export interface SiteSso {
  google?: { clientId: string }
  microsoft?: { tenant: string; clientId: string }
  okta?: { domain: string; clientId: string }
}

export const SETTING_DEFAULTS: SettingValues = {
  'tiers.thresholds': DEFAULT_THRESHOLDS,
  'catalog.auto_approve': {},
  'scores.feed': 'off',
  'catalog.last_sync': null,
  'alerts.unusual': { enabled: true, multiplier: 3, floorUsd: 5 },
  // 400 days covers a full year plus a month to compare against.
  'logs.retention_days': 400,
  'rules.enabled': false,
  // No judge model is picked for the admin. The unsure band and the 2-second limit come from the design, section 5.2.
  'rules.judge': { adapter: 'chat', model: null, secondModel: null, low: 0.35, high: 0.65, timeoutMs: 2000, onFailure: 'flag' },
  'insights': { enabled: false, model: null },
  'site.address': null,
  'site.email': null,
  'site.sso': {},
}

/** Returns the saved value, or the default when nothing is saved or the saved text is not JSON. */
export async function getSetting<K extends keyof SettingValues>(db: Db, key: K): Promise<SettingValues[K]> {
  const row = await db.selectFrom('settings').select('value').where('key', '=', key).executeTakeFirst()
  if (!row) return structuredClone(SETTING_DEFAULTS[key])
  try { return JSON.parse(row.value) as SettingValues[K] } catch { return structuredClone(SETTING_DEFAULTS[key]) }
}

export async function setSetting<K extends keyof SettingValues>(db: Db, key: K, value: SettingValues[K], now: number): Promise<void> {
  const text = JSON.stringify(value)
  await db.insertInto('settings').values({ key, value: text, updated_at: now })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value: text, updated_at: now }))
    .execute()
}
