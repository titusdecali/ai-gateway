import { DEFAULT_THRESHOLDS, rankForTier, type Thresholds, type Tier } from './catalog/tiers'
import { blockedError, noneBlocked, type Blocked } from './budgets'
import type { CatalogModelRow, Db, ProviderKeyRow } from './db/types'
import type { RunRequest } from './envelope'
import { fail } from './errors'
import type { ProviderAdapter } from './providers/types'
import { getSetting } from './settings'
import type { AuthedToken } from './tokens'

// The brief, section 4.3: try the next model up to 2 times.
export const MAX_FALLBACKS = 2

/** The `namespace` value of a tier_settings row that applies to every namespace. */
export const GLOBAL_NAMESPACE = '*'

/**
 * One usable key per provider. The newest active key wins. A draining key is used only when the
 * provider has no active key, and only until its drain time. Retired keys are never used.
 * A draining key with no drain time (null) has no end time. It stays usable, only when the provider
 * has no active key, until an admin retires it.
 */
export async function usableKeys(db: Db, now: number): Promise<Map<string, ProviderKeyRow>> {
  const rows = await db.selectFrom('provider_keys').selectAll()
    .where('status', 'in', ['active', 'draining'])
    .orderBy('created_at', 'desc').orderBy('id', 'desc').execute()
  const byProvider = new Map<string, ProviderKeyRow>()
  for (const r of rows) {
    if (r.status === 'draining' && r.drain_until !== null && now >= r.drain_until) continue
    const have = byProvider.get(r.provider)
    if (!have || (have.status === 'draining' && r.status === 'active')) byProvider.set(r.provider, r)
  }
  return byProvider
}

/**
 * Active models with a known price, a usable key, an adapter, and permission from the token.
 * Models of a provider or with an id in `blocked` (a cap is reached) are left out.
 */
export async function usableModels(db: Db, providers: Record<string, ProviderAdapter>, token: Pick<AuthedToken, 'allowedModels'>, keys: Map<string, ProviderKeyRow>, blocked?: Pick<Blocked, 'providers' | 'models'>): Promise<CatalogModelRow[]> {
  const active = await db.selectFrom('catalog_models').selectAll()
    .where('status', '=', 'active').where('price_source', '!=', 'none').execute()
  return active.filter((m) =>
    keys.has(m.provider) && Object.hasOwn(providers, m.provider) &&
    !blocked?.providers.has(m.provider) && !blocked?.models.has(m.id) &&
    (token.allowedModels === null || token.allowedModels.includes(m.id)))
}

const isScore = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100

/** The saved thresholds. A saved value with a missing or bad field is ignored as a whole. */
export async function readThresholds(db: Db): Promise<Thresholds> {
  const t = await getSetting(db, 'tiers.thresholds') as Partial<Thresholds> | null
  if (t && isScore(t.fastCheapMinSpeed) && isScore(t.fastSmartMinSpeed) && isScore(t.fastSmartMinQuality)) {
    return { fastCheapMinSpeed: t.fastCheapMinSpeed, fastSmartMinSpeed: t.fastSmartMinSpeed, fastSmartMinQuality: t.fastSmartMinQuality }
  }
  return DEFAULT_THRESHOLDS
}

function idList(text: string | null): string[] {
  if (text === null) return []
  try {
    const v: unknown = JSON.parse(text)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}

/**
 * The models to try for a tier, in order: the pick, then up to MAX_FALLBACKS fallbacks.
 * Order: the admin's pinned model, else the tier rule's first model; then the admin's fallback list;
 * then the rest of the tier rule's order. A row for the exact namespace replaces the global row as a whole,
 * even when that row has no pin. A pinned or fallback model is used as the admin set it: it is not
 * checked against the tier's speed and quality thresholds.
 * On the `free` tier, a pinned or fallback model that is not free is ignored.
 */
export async function tierPlan(db: Db, usable: CatalogModelRow[], tier: Tier, namespace: string): Promise<CatalogModelRow[]> {
  const ranked = rankForTier(usable, tier, await readThresholds(db))
  const rows = await db.selectFrom('tier_settings').selectAll()
    .where('tier', '=', tier).where('namespace', 'in', [namespace, GLOBAL_NAMESPACE]).execute()
  const setting = rows.find((r) => r.namespace === namespace) ?? rows.find((r) => r.namespace === GLOBAL_NAMESPACE)
  if (!setting) return ranked.slice(0, 1 + MAX_FALLBACKS)

  const byId = new Map(usable.map((m) => [m.id, m]))
  const named = (ids: string[]) => ids
    .map((id) => byId.get(id))
    .filter((m): m is CatalogModelRow => m !== undefined && (tier !== 'free' || m.is_free === 1))
  const pin = setting.pinned_model === null ? [] : named([setting.pinned_model])
  const order = [...(pin.length > 0 ? pin : ranked.slice(0, 1)), ...named(idList(setting.fallback_models)), ...ranked]
  return [...new Map(order.map((m) => [m.id, m])).values()].slice(0, 1 + MAX_FALLBACKS)
}

/**
 * The models to try for one request. A request that names a model gets that model only, with no fallback.
 * When caps in `blocked` leave no model but the models would be usable without them, the error is budget_exceeded.
 */
export async function routeFor(db: Db, providers: Record<string, ProviderAdapter>, token: AuthedToken, req: Pick<RunRequest, 'tier' | 'model' | 'namespace'>, keys: Map<string, ProviderKeyRow>, blocked?: Blocked): Promise<CatalogModelRow[]> {
  const usable = await usableModels(db, providers, token, keys, blocked)
  let plan: CatalogModelRow[]
  if (req.model !== null) {
    const pinned = usable.find((m) => m.id === req.model)
    plan = pinned ? [pinned] : []
  } else {
    plan = await tierPlan(db, usable, req.tier!, req.namespace)
  }
  if (plan.length > 0) return plan
  // Nothing is left. When the call would have a model without the caps, a cap is the reason.
  // Name the cap that removed the first model this call would have used.
  if (blocked && !noneBlocked(blocked)) {
    const open = await routeFor(db, providers, token, req, keys).catch(() => [])
    if (open.length > 0) throw blockedError(blocked, open[0])
  }
  if (req.model !== null) throw fail('model_not_allowed', `Model "${req.model}" is not available to this token.`, 'Call GET /v1/models to list the models this token may use.')
  return plan
}
