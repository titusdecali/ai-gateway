import { inChunks, insertRowsPerStatement } from '../db/d1'
import type { CatalogModelRow, ModelStatus } from '../db/types'
import type { Deps } from '../pipeline'
import { usableKeys } from '../routing'
import { getSetting, setSetting, type SyncProviderReport, type SyncReport } from '../settings'
import { decryptSecret } from '../vault'
import { estimateScores, feedKeyFor, SCORE_FEEDS } from './scores'
import { SOURCES } from './sources'
import { openRouterPublicPrices } from './sources/openrouter'
import { SourceError, type CatalogSource, type SourceModel } from './sources/types'

// The brief, section 4.1: every 6 hours by default.
export const CATALOG_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000

// Rows per INSERT. A catalog row has 16 columns. 100 rows stay far below the parameter limit of
// SQLite (32,766) and Postgres (65,535). Cloudflare D1 allows 100 bound parameters per statement,
// so the D1 driver in Plan 7 needs a smaller batch.
const INSERT_BATCH = 100

export type SyncDeps = Pick<Deps, 'db' | 'masterKey' | 'fetch' | 'now'>
type Prices = { inputPrice: number; outputPrice: number; cachedInputPrice: number | null }

const price = (v: number | null): v is number => v !== null && Number.isFinite(v) && v >= 0
/** A message that is safe to store. Only SourceError messages are known to hold no key. */
const safe = (e: unknown) => (e instanceof SourceError ? e.message : 'unexpected error')

/**
 * Pulls each provider's model list and updates the catalog.
 * - Only providers with a usable key are asked.
 * - New models are `pending`, or `active` when auto-approve is on for the provider and a price is known.
 * - Models a provider no longer lists become `retired`. A failed or empty list retires nothing.
 * - Admin prices and admin scores are never overwritten.
 */
export async function syncCatalog(deps: SyncDeps, sources: Record<string, CatalogSource> = SOURCES): Promise<SyncReport> {
  const now = deps.now()
  const keys = await usableKeys(deps.db, now)
  const autoApprove = await getSetting(deps.db, 'catalog.auto_approve')
  const report: SyncReport = { time: now, providers: {}, scoreFeed: null }

  // 1. Ask every provider that has a key.
  const lists = new Map<string, SourceModel[]>()
  for (const [provider, source] of Object.entries(sources)) {
    const key = keys.get(provider)
    if (!key) continue
    const entry: SyncProviderReport = { ok: false, added: 0, updated: 0, retired: 0 }
    report.providers[provider] = entry
    try {
      const listed = await source.list(await decryptSecret(deps.masterKey, key), deps.fetch)
      const byId = new Map<string, SourceModel>()
      for (const m of listed) {
        const pricesOk = (m.inputPrice === null && m.outputPrice === null) || (price(m.inputPrice) && price(m.outputPrice))
        if (typeof m.providerModelId === 'string' && m.providerModelId !== '' && pricesOk) byId.set(m.providerModelId, m)
      }
      if (byId.size === 0) { entry.error = 'the provider returned no models'; continue }
      lists.set(provider, [...byId.values()])
      entry.ok = true
    } catch (e) {
      entry.error = safe(e)
    }
  }

  // 2. Some providers list no prices. Look those models up in OpenRouter's public list, once.
  let publicPrices = new Map<string, Prices>()
  if ([...lists.values()].some((models) => models.some((m) => m.inputPrice === null))) {
    try { publicPrices = await openRouterPublicPrices(deps.fetch) } catch { /* the models are stored with no price */ }
  }

  // 3. Merge each list into the catalog.
  for (const [provider, models] of lists) {
    const entry = report.providers[provider]!
    const existing = new Map((await deps.db.selectFrom('catalog_models').selectAll().where('provider', '=', provider).execute()).map((r) => [r.provider_model_id, r]))
    const inserts: CatalogModelRow[] = []
    for (const m of models) {
      const own: Prices | null = price(m.inputPrice) && price(m.outputPrice)
        ? { inputPrice: m.inputPrice, outputPrice: m.outputPrice, cachedInputPrice: price(m.cachedInputPrice) ? m.cachedInputPrice : null }
        : null
      const found = own ?? publicPrices.get(`${provider}/${m.providerModelId}`) ?? null
      const priceSource = own ? 'provider' : found ? 'openrouter' : 'none'
      const fresh: ModelStatus = autoApprove[provider] === true && found !== null ? 'active' : 'pending'
      const row = existing.get(m.providerModelId)
      if (!row) {
        const prices = { input_price: found?.inputPrice ?? 0, output_price: found?.outputPrice ?? 0 }
        const is_free = found !== null && found.inputPrice === 0 && found.outputPrice === 0 ? 1 : 0
        inserts.push({
          id: `${provider}/${m.providerModelId}`, provider, provider_model_id: m.providerModelId,
          context_window: m.contextWindow, ...prices, cached_input_price: found?.cachedInputPrice ?? null,
          modalities: JSON.stringify(m.modalities), is_free, first_seen: now, status: fresh,
          ...estimateScores({ ...prices, is_free }), quality_source: 'estimated', speed_source: 'estimated', price_source: priceSource,
        })
        continue
      }
      const next: Partial<CatalogModelRow> = {}
      // An admin price is kept. A row that has a price keeps it when the provider stops listing one.
      if (row.price_source !== 'admin' && found !== null) {
        const is_free = found.inputPrice === 0 && found.outputPrice === 0 ? 1 : 0
        if (row.input_price !== found.inputPrice || row.output_price !== found.outputPrice || row.cached_input_price !== found.cachedInputPrice || row.price_source !== priceSource || row.is_free !== is_free) {
          Object.assign(next, { input_price: found.inputPrice, output_price: found.outputPrice, cached_input_price: found.cachedInputPrice, price_source: priceSource, is_free })
        }
      }
      if (row.context_window !== m.contextWindow && m.contextWindow !== null) next.context_window = m.contextWindow
      const modalities = JSON.stringify(m.modalities)
      if (row.modalities !== modalities) next.modalities = modalities
      if (row.status === 'retired') next.status = fresh
      // A model that had no price and now has one is approved like a new model.
      else if (row.status === 'pending' && row.price_source === 'none' && found !== null) next.status = fresh
      if (Object.keys(next).length > 0) {
        // The price columns are guarded again in SQL: an admin may save a price after this row was read.
        const { input_price, output_price, cached_input_price, price_source, is_free, ...rest } = next
        const priced = { input_price, output_price, cached_input_price, price_source, is_free }
        const hasPrice = input_price !== undefined
        if (Object.keys(rest).length > 0) await deps.db.updateTable('catalog_models').set(rest).where('id', '=', row.id).execute()
        if (hasPrice) await deps.db.updateTable('catalog_models').set(priced).where('id', '=', row.id).where('price_source', '!=', 'admin').execute()
        entry.updated++
      }
    }
    // D1 binds at most 100 values per statement, so a row of 16 columns gives 6 rows per INSERT there.
    const perInsert = insertRowsPerStatement(deps.db, inserts[0] ? Object.keys(inserts[0]).length : 1, INSERT_BATCH)
    for (let i = 0; i < inserts.length; i += perInsert) {
      // A row with the same id may have been added since the read above. Keep it.
      await deps.db.insertInto('catalog_models').values(inserts.slice(i, i + perInsert)).onConflict((oc) => oc.column('id').doNothing()).execute()
    }
    entry.added = inserts.length
    const listed = new Set(models.map((m) => m.providerModelId))
    const gone = [...existing.values()].filter((r) => r.status !== 'retired' && !listed.has(r.provider_model_id)).map((r) => r.id)
    // An empty list would make `in ()`, which Postgres refuses.
    if (gone.length > 0) {
      for (const ids of inChunks(gone)) await deps.db.updateTable('catalog_models').set({ status: 'retired' }).where('id', 'in', ids).execute()
      entry.retired = gone.length
    }
  }

  // 4. Scores. Feed quality first when the feed is on, then estimates for every score no admin or feed has set.
  let feedScores: Map<string, number> | null = null
  const feedId = await getSetting(deps.db, 'scores.feed')
  const feed = feedId === 'off' ? undefined : SCORE_FEEDS[feedId]
  if (feed) {
    const key = keys.get('openrouter')
    if (!key) report.scoreFeed = { ok: false, matched: 0, error: 'the feed needs an OpenRouter key' }
    else {
      try {
        const scores = await feed.fetch(await decryptSecret(deps.masterKey, key), deps.fetch)
        // An empty feed would send every feed score back to an estimate. Treat it as a failure.
        if (scores.size === 0) report.scoreFeed = { ok: false, matched: 0, error: 'the feed returned no scores' }
        else { feedScores = scores; report.scoreFeed = { ok: true, matched: 0 } }
      } catch (e) {
        report.scoreFeed = { ok: false, matched: 0, error: safe(e) }
      }
    }
  }
  // Models with the same new score are updated together, in groups of ids. One UPDATE per model would be
  // thousands of statements after a wide change, and D1 limits the queries one request may make.
  const qualityGroups = new Map<string, { set: Partial<CatalogModelRow>; ids: string[] }>()
  const speedGroups = new Map<string, { set: Partial<CatalogModelRow>; ids: string[] }>()
  const group = (groups: typeof qualityGroups, set: Partial<CatalogModelRow>, id: string) => {
    const key = JSON.stringify(set)
    const g = groups.get(key)
    if (g) g.ids.push(id)
    else groups.set(key, { set, ids: [id] })
  }
  for (const row of await deps.db.selectFrom('catalog_models').selectAll().where('status', '!=', 'retired').execute()) {
    const estimate = estimateScores(row)
    const next: Partial<CatalogModelRow> = {}
    const nextSpeed: Partial<CatalogModelRow> = {}
    if (row.quality_source !== 'admin') {
      const fromFeed = feedScores?.get(feedKeyFor(row))
      if (fromFeed !== undefined) {
        if (report.scoreFeed) report.scoreFeed.matched++
        if (row.quality !== fromFeed || row.quality_source !== 'feed') Object.assign(next, { quality: fromFeed, quality_source: 'feed' })
      } else if (row.quality_source === 'feed' && feedScores === null) {
        // The feed is off or failed this run. Keep the last feed score.
      } else if (row.quality !== estimate.quality || row.quality_source !== 'estimated') {
        Object.assign(next, { quality: estimate.quality, quality_source: 'estimated' })
      }
    }
    if (row.speed_source !== 'admin' && (row.speed !== estimate.speed || row.speed_source !== 'estimated')) {
      Object.assign(nextSpeed, { speed: estimate.speed, speed_source: 'estimated' })
    }
    if (Object.keys(next).length > 0) group(qualityGroups, next, row.id)
    if (Object.keys(nextSpeed).length > 0) group(speedGroups, nextSpeed, row.id)
  }
  // Each update is guarded in SQL: an admin may save a score after the rows were read.
  for (const g of qualityGroups.values()) {
    for (const ids of inChunks(g.ids)) await deps.db.updateTable('catalog_models').set(g.set).where('id', 'in', ids).where('quality_source', '!=', 'admin').execute()
  }
  for (const g of speedGroups.values()) {
    for (const ids of inChunks(g.ids)) await deps.db.updateTable('catalog_models').set(g.set).where('id', 'in', ids).where('speed_source', '!=', 'admin').execute()
  }

  await setSetting(deps.db, 'catalog.last_sync', report, now)
  return report
}
