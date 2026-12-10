import type { Db } from '../db/types'
import { GLOBAL_NAMESPACE, MAX_FALLBACKS } from '../routing'
import { setSetting, getSetting, type SettingValues } from '../settings'
import { estimateScores } from './scores'
import { SOURCES } from './sources'
import { TIERS, type Thresholds } from './tiers'

/** Bad input from an admin. The message tells a person what to fix. */
export class AdminInputError extends Error { constructor(m: string) { super(m); this.name = 'AdminInputError' } }

const isScore = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100
const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

async function requireModel(db: Db, id: string) {
  const row = await db.selectFrom('catalog_models').selectAll().where('id', '=', id).executeTakeFirst()
  if (!row) throw new AdminInputError(`No model with id "${id}".`)
  return row
}

/** Only the sync retires a model. A retire set here would be undone by the next sync. */
export async function setModelStatus(db: Db, id: string, status: 'active' | 'pending'): Promise<void> {
  if (status !== 'active' && status !== 'pending') {
    throw new AdminInputError('A model can be set to "active" or "pending". Use "pending" to stop routing to a model.')
  }
  const row = await requireModel(db, id)
  if (status === 'active' && row.price_source === 'none') throw new AdminInputError('Set a price for this model before you approve it.')
  await db.updateTable('catalog_models').set({ status }).where('id', '=', id).execute()
}

/** A number is saved as an admin score. `null` puts the estimate back. `undefined` leaves the value alone. */
export async function setModelScores(db: Db, id: string, scores: { quality?: number | null; speed?: number | null }): Promise<void> {
  const row = await requireModel(db, id)
  for (const v of [scores.quality, scores.speed]) {
    if (v !== undefined && v !== null && !isScore(v)) throw new AdminInputError('A score is a number from 0 to 100.')
  }
  const estimate = estimateScores(row)
  const next: { quality?: number; quality_source?: 'admin' | 'estimated'; speed?: number; speed_source?: 'admin' | 'estimated' } = {}
  if (scores.quality !== undefined) Object.assign(next, scores.quality === null ? { quality: estimate.quality, quality_source: 'estimated' } : { quality: scores.quality, quality_source: 'admin' })
  if (scores.speed !== undefined) Object.assign(next, scores.speed === null ? { speed: estimate.speed, speed_source: 'estimated' } : { speed: scores.speed, speed_source: 'admin' })
  if (Object.keys(next).length > 0) await db.updateTable('catalog_models').set(next).where('id', '=', id).execute()
}

export async function setModelPrice(db: Db, id: string, p: { inputPrice: number; outputPrice: number; cachedInputPrice?: number | null }): Promise<void> {
  await requireModel(db, id)
  const cached = p.cachedInputPrice ?? null
  if (!isPrice(p.inputPrice) || !isPrice(p.outputPrice) || (cached !== null && !isPrice(cached))) {
    throw new AdminInputError('A price is a number of USD per million tokens, 0 or more.')
  }
  await db.updateTable('catalog_models').set({
    input_price: p.inputPrice, output_price: p.outputPrice, cached_input_price: cached, price_source: 'admin',
    is_free: p.inputPrice === 0 && p.outputPrice === 0 ? 1 : 0,
  }).where('id', '=', id).execute()
}

export async function setTierSetting(
  db: Db, s: { namespace: string; tier: string; pinnedModel: string | null; fallbackModels: string[] }, now: number,
): Promise<void> {
  if (!(TIERS as readonly string[]).includes(s.tier)) throw new AdminInputError(`Unknown tier "${s.tier}".`)
  if (s.namespace !== GLOBAL_NAMESPACE) {
    const ns = await db.selectFrom('namespaces').select('name').where('name', '=', s.namespace).executeTakeFirst()
    if (!ns) throw new AdminInputError(`Namespace "${s.namespace}" is not registered.`)
  }
  // The pin is not repeated in the fallbacks, and no id is listed twice.
  const fallbackModels = [...new Set(s.fallbackModels)].filter((id) => id !== s.pinnedModel)
  if (fallbackModels.length > MAX_FALLBACKS) throw new AdminInputError(`A tier has at most ${MAX_FALLBACKS} fallback models.`)
  const named = [...(s.pinnedModel === null ? [] : [s.pinnedModel]), ...fallbackModels]
  const found = new Map<string, { is_free: number }>()
  // An empty list would make `in ()`, which Postgres refuses.
  if (named.length > 0) {
    for (const r of await db.selectFrom('catalog_models').select(['id', 'is_free']).where('id', 'in', named).execute()) found.set(r.id, r)
  }
  for (const id of named) if (!found.has(id)) throw new AdminInputError(`No model with id "${id}".`)
  if (s.tier === 'free') {
    if (s.pinnedModel !== null && found.get(s.pinnedModel)!.is_free !== 1) throw new AdminInputError('Only a free model can be pinned on the free tier.')
    if (fallbackModels.some((id) => found.get(id)!.is_free !== 1)) throw new AdminInputError('Only a free model can be a fallback on the free tier.')
  }
  if (s.pinnedModel === null && fallbackModels.length === 0) {
    await db.deleteFrom('tier_settings').where('namespace', '=', s.namespace).where('tier', '=', s.tier).execute()
    return
  }
  const fallback = fallbackModels.length > 0 ? JSON.stringify(fallbackModels) : null
  await db.insertInto('tier_settings')
    .values({ namespace: s.namespace, tier: s.tier, pinned_model: s.pinnedModel, fallback_models: fallback, updated_at: now })
    .onConflict((oc) => oc.columns(['namespace', 'tier']).doUpdateSet({ pinned_model: s.pinnedModel, fallback_models: fallback, updated_at: now }))
    .execute()
}

export async function setThresholds(db: Db, t: Thresholds, now: number): Promise<void> {
  if (!t || !isScore(t.fastCheapMinSpeed) || !isScore(t.fastSmartMinSpeed) || !isScore(t.fastSmartMinQuality)) {
    throw new AdminInputError('A threshold is a number from 0 to 100.')
  }
  await setSetting(db, 'tiers.thresholds', {
    fastCheapMinSpeed: t.fastCheapMinSpeed, fastSmartMinSpeed: t.fastSmartMinSpeed, fastSmartMinQuality: t.fastSmartMinQuality,
  }, now)
}

/** `known` is the list of providers this gateway can list models for. It defaults to the built-in ones. */
export async function setAutoApprove(db: Db, provider: string, on: boolean, now: number, known: Record<string, unknown> = SOURCES): Promise<void> {
  if (!Object.hasOwn(known, provider)) throw new AdminInputError(`This gateway cannot list models for "${provider}".`)
  const saved = { ...await getSetting(db, 'catalog.auto_approve') }
  if (on) saved[provider] = true
  else delete saved[provider]
  await setSetting(db, 'catalog.auto_approve', saved, now)
}

/**
 * One choice for a provider. "all": every model with a known price may be used now, and new ones as later syncs find them.
 * "choose": only the models an admin turns on; new ones stay off. Models already turned on stay on. Returns how many were turned on now.
 */
export async function setModelAccess(db: Db, provider: string, mode: 'all' | 'choose', now: number, known: Record<string, unknown> = SOURCES): Promise<number> {
  await setAutoApprove(db, provider, mode === 'all', now, known)
  if (mode === 'choose') return 0
  // A model with no price cannot be counted against budgets, so it stays off until an admin sets a price.
  const r = await db.updateTable('catalog_models').set({ status: 'active' })
    .where('provider', '=', provider).where('status', '=', 'pending').where('price_source', '!=', 'none').executeTakeFirst()
  return Number(r.numUpdatedRows)
}

export async function setScoreFeed(db: Db, feed: SettingValues['scores.feed'], now: number): Promise<void> {
  if (feed !== 'off' && feed !== 'openrouter-benchmarks') throw new AdminInputError(`Unknown score feed "${String(feed)}".`)
  await setSetting(db, 'scores.feed', feed, now)
  if (feed === 'off') {
    // A feed score must not stay in use after the feed is turned off.
    for (const row of await db.selectFrom('catalog_models').selectAll().where('quality_source', '=', 'feed').execute()) {
      await db.updateTable('catalog_models').set({ quality: estimateScores(row).quality, quality_source: 'estimated' }).where('id', '=', row.id).execute()
    }
  }
}
