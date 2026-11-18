import { DEFAULT_THRESHOLDS, type Thresholds } from './catalog/tiers'
import type { Db } from './db/types'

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
}

export const SETTING_DEFAULTS: SettingValues = {
  'tiers.thresholds': DEFAULT_THRESHOLDS,
  'catalog.auto_approve': {},
  'scores.feed': 'off',
  'catalog.last_sync': null,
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
