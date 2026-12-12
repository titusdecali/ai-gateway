import type { Context } from 'hono'
import { z } from 'zod'
import { createAlertRule, deleteAlertRule, setUnusualSettings, updateAlertRule } from '../alerts/rules'
import { AdminInputError, setAutoApprove, setModelAccess, setModelPrice, setModelScores, setModelStatus, setScoreFeed, setThresholds, setTierSetting } from '../catalog/admin'
import { SCORE_FEEDS } from '../catalog/scores'
import type { CatalogSource } from '../catalog/sources/types'
import { syncCatalog } from '../catalog/sync'
import { TIERS } from '../catalog/tiers'
import { blockedByCaps } from '../budgets'
import type { AlertRuleRow, CatalogModelRow, ModelStatus, RuleRow } from '../db/types'
import { fail } from '../errors'
import { MIN_RETENTION_DAYS } from '../jobs'
import type { Deps } from '../pipeline'
import { createRule, deleteRule, moveRule, setJudgeSettings, setRulesEnabled, updateRule } from '../rules/admin'
import { testRules } from '../rules/run'
import { RULE_ACTIONS, RULE_KINDS } from '../rules/types'
import { GLOBAL_NAMESPACE, readThresholds, tierPlan, usableKeys, usableModels } from '../routing'
import { getSetting, setSetting } from '../settings'
import { measure, nextWindowStart, type Scope, windowStart } from '../spend'
import { safeList, type AdminApp } from './app'
import { readBody, requireRole } from './session'

// Routes for models, tiers, the catalog sync, alerts, rules, and settings.

const DEFAULT_PAGE = 50
const MAX_PAGE = 200
// Ten years. A larger number is a typo, and it would keep call logs far longer than anyone plans to.
const MAX_RETENTION_DAYS = 3650
// A sample prompt for the rule test box is a few messages. This stops a huge body from being checked.
const MAX_TEST_MESSAGES = 50
// The chat judge speaks the OpenAI chat format. The provider named "anthropic" does not.
const NON_CHAT_PROVIDER = 'anthropic'
const MODEL_STATUSES: ModelStatus[] = ['active', 'pending', 'retired']

const score = z.number().nullable().optional()
const alertFields = {
  name: z.string(),
  kind: z.enum(['alert', 'cap']),
  scopeType: z.enum(['all', 'namespace', 'actor', 'owner', 'provider', 'model']),
  scopeValue: z.string().nullable(),
  metric: z.enum(['spend', 'calls']),
  window: z.enum(['hour', 'day', 'month']),
  threshold: z.number(),
  recipients: z.array(z.string()),
  notifyOwner: z.boolean(),
  enabled: z.boolean().optional(),
}
const ruleFields = {
  name: z.string(),
  enabled: z.boolean(),
  scopeNamespace: z.string().nullable(),
  kind: z.enum(RULE_KINDS),
  settings: z.unknown(),
  action: z.enum(RULE_ACTIONS),
}
const judgeSchema = z.strictObject({
  adapter: z.enum(['chat', 'jev']),
  model: z.string().nullable(),
  secondModel: z.string().nullable(),
  low: z.number(), high: z.number(), timeoutMs: z.number(),
  onFailure: z.enum(['flag', 'block']),
})

const alertRuleOut = (r: AlertRuleRow) => ({
  id: r.id, name: r.name, kind: r.kind, scopeType: r.scope_type, scopeValue: r.scope_value, metric: r.metric, window: r.time_window,
  threshold: r.threshold, recipients: safeList(r.recipients), notifyOwner: r.notify_owner === 1, enabled: r.enabled === 1, createdAt: r.created_at,
})

function ruleOut(r: RuleRow) {
  let settings: unknown = {}
  try { settings = JSON.parse(r.settings) } catch { /* a bad stored value shows as empty */ }
  return { id: r.id, name: r.name, enabled: r.enabled === 1, position: r.position, scopeNamespace: r.scope_namespace, kind: r.kind, settings, action: r.action }
}

const modelOut = (m: CatalogModelRow, blockedByCap: boolean) => ({
  id: m.id, provider: m.provider, providerModelId: m.provider_model_id, status: m.status, contextWindow: m.context_window,
  inputPrice: m.input_price, outputPrice: m.output_price, cachedInputPrice: m.cached_input_price, isFree: m.is_free === 1,
  quality: m.quality, speed: m.speed, qualitySource: m.quality_source, speedSource: m.speed_source, priceSource: m.price_source,
  firstSeen: m.first_seen, blockedByCap,
})

/** `limit` and `cursor` from the query. A bad value is a 400. */
function pageOf(c: Context): { limit: number; cursor: { time: number; id: string } | null } {
  const bad = (what: string) => fail('invalid_input', `The ${what} is not valid.`, `Use a whole number from 1 to ${MAX_PAGE} for limit, and the cursor from the last page.`)
  const raw = c.req.query('limit')
  let limit = DEFAULT_PAGE
  if (raw !== undefined) {
    limit = Number(raw)
    if (!/^\d+$/.test(raw) || limit < 1 || limit > MAX_PAGE) throw bad('limit')
  }
  const text = c.req.query('cursor')
  if (text === undefined || text === '') return { limit, cursor: null }
  const m = /^(\d{1,16}):(.{1,100})$/.exec(text)
  if (!m) throw bad('cursor')
  return { limit, cursor: { time: Number(m[1]), id: m[2]! } }
}

/**
 * Admin routes for models, tiers, sync, alerts, rules, and settings.
 * `sources` replaces the real provider model lists. Tests pass fake ones.
 */
export function configRoutes(deps: Deps, sources?: Record<string, CatalogSource>) {
  const viewer = requireRole(deps, 'viewer')
  const engineer = requireRole(deps, 'engineer')
  const admin = requireRole(deps, 'admin')

  /** Active models the chat judge can call. */
  const judgeModels = async () => (await deps.db.selectFrom('catalog_models').selectAll().where('status', '=', 'active').orderBy('id').execute())
    .filter((m) => m.provider !== NON_CHAT_PROVIDER)

  return (app: AdminApp) => {
    // Models
    app.get('/models', engineer, async (c) => {
      const status = c.req.query('status')
      if (status !== undefined && !(MODEL_STATUSES as string[]).includes(status)) {
        throw fail('invalid_input', 'The status is not valid.', `Use one of: ${MODEL_STATUSES.join(', ')}.`)
      }
      const provider = c.req.query('provider')
      const text = c.req.query('q')?.trim().toLowerCase()
      let q = deps.db.selectFrom('catalog_models').selectAll()
      if (status) q = q.where('status', '=', status as ModelStatus)
      if (provider) q = q.where('provider', '=', provider)
      const blocked = await blockedByCaps(deps.db, deps.now())
      const rows = (await q.orderBy('id').execute()).filter((m) => !text || m.id.toLowerCase().includes(text))
      return c.json({ models: rows.map((m) => modelOut(m, blocked.providers.has(m.provider) || blocked.models.has(m.id))) })
    })

    app.post('/models/:id{.+}/status', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ status: z.enum(['active', 'pending']) }))
      await setModelStatus(deps.db, c.req.param('id'), body.status)
      return c.json({ ok: true })
    })

    app.post('/models/:id{.+}/scores', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ quality: score, speed: score }))
      await setModelScores(deps.db, c.req.param('id'), body)
      return c.json({ ok: true })
    })

    app.post('/models/:id{.+}/price', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ inputPrice: z.number(), outputPrice: z.number(), cachedInputPrice: z.number().nullable().optional() }))
      await setModelPrice(deps.db, c.req.param('id'), body)
      const free = body.inputPrice === 0 && body.outputPrice === 0
      return c.json({ ok: true, ...(free ? { warning: 'Both prices are 0, so this model counts as free and is not charged.' } : {}) })
    })

    // Tiers
    app.get('/tiers', engineer, async (c) => {
      const namespace = c.req.query('namespace') || GLOBAL_NAMESPACE
      const blocked = await blockedByCaps(deps.db, deps.now())
      const usable = await usableModels(deps.db, deps.providers, { allowedModels: null }, await usableKeys(deps.db, deps.now()), blocked)
      const rows = await deps.db.selectFrom('tier_settings').selectAll().where('namespace', '=', namespace).execute()
      const tiers = []
      for (const tier of TIERS) {
        const row = rows.find((r) => r.tier === tier)
        tiers.push({
          tier,
          plan: (await tierPlan(deps.db, usable, tier, namespace)).map((m) => ({
            id: m.id, provider: m.provider, quality: m.quality, speed: m.speed, inputPrice: m.input_price, outputPrice: m.output_price,
          })),
          setting: row ? { pinnedModel: row.pinned_model, fallbackModels: row.fallback_models === null ? [] : safeList(row.fallback_models), updatedAt: row.updated_at } : null,
        })
      }
      return c.json({ namespace, thresholds: await readThresholds(deps.db), tiers })
    })

    app.put('/tiers/thresholds', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ fastCheapMinSpeed: z.number(), fastSmartMinSpeed: z.number(), fastSmartMinQuality: z.number() }))
      await setThresholds(deps.db, body, deps.now())
      return c.json({ ok: true })
    })

    app.put('/tiers/setting', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ namespace: z.string(), tier: z.string(), pinnedModel: z.string().nullable(), fallbackModels: z.array(z.string()) }))
      await setTierSetting(deps.db, body, deps.now())
      return c.json({ ok: true })
    })

    // Catalog sync
    app.get('/sync', engineer, async (c) => {
      const scoreFeed = await getSetting(deps.db, 'scores.feed')
      return c.json({
        lastSync: await getSetting(deps.db, 'catalog.last_sync'),
        autoApprove: await getSetting(deps.db, 'catalog.auto_approve'),
        scoreFeed,
        // The text to show beside scores that came from the feed. Null while the feed is off.
        scoreFeedAttribution: Object.hasOwn(SCORE_FEEDS, scoreFeed) ? SCORE_FEEDS[scoreFeed]!.attribution : null,
      })
    })

    app.post('/sync', admin, async (c) => c.json(await syncCatalog(deps, sources ?? deps.catalogSources)))

    app.put('/sync/auto-approve', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ provider: z.string(), enabled: z.boolean() }))
      await setAutoApprove(deps.db, body.provider, body.enabled, deps.now(), sources ?? deps.catalogSources)
      return c.json({ ok: true })
    })

    app.put('/models/access', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ provider: z.string(), mode: z.enum(['all', 'choose']) }))
      return c.json({ ok: true, turnedOn: await setModelAccess(deps.db, body.provider, body.mode, deps.now(), sources ?? deps.catalogSources) })
    })

    app.put('/scores/feed', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ feed: z.string() }))
      await setScoreFeed(deps.db, body.feed as 'off', deps.now())
      const attribution = Object.hasOwn(SCORE_FEEDS, body.feed) ? SCORE_FEEDS[body.feed]!.attribution : null
      return c.json({ ok: true, feed: body.feed, attribution })
    })

    // Alerts. Reading is open to viewer and engineer, so a finance manager or an engineer can see
    // what will email or block them; only admin may write. Neither route's fields hold a secret or
    // a token, so nothing needs to be stripped for the lower roles.
    app.get('/alert-rules', viewer, async (c) => {
      const rows = await deps.db.selectFrom('alert_rules').selectAll().orderBy('created_at').orderBy('id').execute()
      const now = deps.now()
      // How far each rule is into its current day, hour or month, for the meter on the Alerts page.
      // A '*' rule ("each one on its own") has no single figure.
      const rules = await Promise.all(rows.map(async (r) => {
        const scope: Scope | null = r.scope_type === 'all' ? { type: 'all', value: null }
          : r.scope_value && r.scope_value !== '*' ? { type: r.scope_type, value: r.scope_value } : null
        const current = scope ? await measure(deps.db, scope, r.metric, windowStart(now, r.time_window), nextWindowStart(now, r.time_window)) : null
        return { ...alertRuleOut(r), current }
      }))
      // Spending caps on active access keys, so the Alerts page can show them.
      const keyLimits = await deps.db.selectFrom('gateway_tokens')
        .select(['label', 'actor_id as caller', 'daily_cap_usd as dailyUsd', 'monthly_cap_usd as monthlyUsd'])
        .where('revoked_at', 'is', null)
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', now)]))
        .where((eb) => eb.or([eb('daily_cap_usd', 'is not', null), eb('monthly_cap_usd', 'is not', null)]))
        .orderBy('label')
        .execute()
      return c.json({ rules, keyLimits })
    })

    app.post('/alert-rules', admin, async (c) => {
      const body = await readBody(c, z.strictObject(alertFields))
      return c.json({ ok: true, id: await createAlertRule(deps.db, body, deps.now()) })
    })

    app.patch('/alert-rules/:id', admin, async (c) => {
      const body = await readBody(c, z.strictObject(alertFields).partial())
      await updateAlertRule(deps.db, c.req.param('id'), body as Parameters<typeof updateAlertRule>[2])
      return c.json({ ok: true })
    })

    app.delete('/alert-rules/:id', admin, async (c) => {
      await deleteAlertRule(deps.db, c.req.param('id'))
      return c.json({ ok: true })
    })

    app.get('/alert-events', viewer, async (c) => {
      const { limit, cursor } = pageOf(c)
      let q = deps.db.selectFrom('alert_events').selectAll()
      if (cursor) q = q.where((eb) => eb.or([eb('time', '<', cursor.time), eb.and([eb('time', '=', cursor.time), eb('id', '<', cursor.id)])]))
      // One extra row tells whether another page exists.
      const rows = await q.orderBy('time', 'desc').orderBy('id', 'desc').limit(limit + 1).execute()
      const page = rows.slice(0, limit)
      const last = page[page.length - 1]
      return c.json({
        events: page.map((e) => ({
          id: e.id, time: e.time, ruleId: e.rule_id, kind: e.kind, scope: e.scope, value: e.value, threshold: e.threshold, emailed: e.emailed === 1, emailError: e.email_error,
        })),
        nextCursor: rows.length > limit && last ? `${last.time}:${last.id}` : null,
      })
    })

    app.get('/unusual', admin, async (c) => c.json(await getSetting(deps.db, 'alerts.unusual')))

    app.put('/unusual', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ enabled: z.boolean(), multiplier: z.number(), floorUsd: z.number() }))
      await setUnusualSettings(deps.db, body, deps.now())
      return c.json({ ok: true })
    })

    // Rules. The fixed paths come before the paths with an id.
    app.get('/rules', admin, async (c) => {
      const rows = await deps.db.selectFrom('rules').selectAll().orderBy('position').orderBy('id').execute()
      return c.json({ rules: rows.map(ruleOut) })
    })

    app.post('/rules', admin, async (c) => {
      const body = await readBody(c, z.strictObject(ruleFields))
      return c.json({ ok: true, id: await createRule(deps.db, body, deps.now()) })
    })

    app.get('/rules/enabled', admin, async (c) => c.json({ enabled: await getSetting(deps.db, 'rules.enabled') }))

    app.put('/rules/enabled', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ enabled: z.boolean() }))
      await setRulesEnabled(deps.db, body.enabled, deps.now())
      return c.json({ ok: true })
    })

    app.get('/rules/judge', admin, async (c) => c.json({
      settings: await getSetting(deps.db, 'rules.judge'),
      models: (await judgeModels()).map((m) => ({ id: m.id, provider: m.provider })),
    }))

    app.put('/rules/judge', admin, async (c) => {
      const body = await readBody(c, judgeSchema)
      const allowed = new Set((await judgeModels()).map((m) => m.id))
      for (const id of [body.model, body.secondModel]) {
        if (id !== null && !allowed.has(id)) throw new AdminInputError(`The model "${id}" cannot be a judge. Pick an active model from a provider other than ${NON_CHAT_PROVIDER}.`)
      }
      await setJudgeSettings(deps.db, body, deps.now())
      return c.json({ ok: true })
    })

    app.post('/rules/test', admin, async (c) => {
      const body = await readBody(c, z.strictObject({
        namespace: z.string(), model: z.string(), purpose: z.string().nullable(), maxOutputTokens: z.number().int().nullable(),
        messages: z.array(z.looseObject({ role: z.string(), content: z.unknown() })).max(MAX_TEST_MESSAGES),
      }))
      return c.json(await testRules(deps, { ...body, messages: body.messages.map((m) => ({ role: m.role, content: m.content })) }))
    })

    app.patch('/rules/:id', admin, async (c) => {
      const body = await readBody(c, z.strictObject(ruleFields).partial())
      await updateRule(deps.db, c.req.param('id'), body)
      return c.json({ ok: true })
    })

    app.delete('/rules/:id', admin, async (c) => {
      await deleteRule(deps.db, c.req.param('id'))
      return c.json({ ok: true })
    })

    app.post('/rules/:id/move', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ position: z.number() }))
      await moveRule(deps.db, c.req.param('id'), body.position)
      return c.json({ ok: true })
    })

    // Settings. GET /settings and the email, address, and sign-in routes are in routes-site.ts.
    app.put('/settings/retention', admin, async (c) => {
      const body = await readBody(c, z.strictObject({ days: z.number().int() }))
      if (body.days < MIN_RETENTION_DAYS || body.days > MAX_RETENTION_DAYS) {
        throw new AdminInputError(`Logs are kept from ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS} days. A month cap and the unusual-usage check need ${MIN_RETENTION_DAYS} days of rows.`)
      }
      await setSetting(deps.db, 'logs.retention_days', body.days, deps.now())
      return c.json({ ok: true })
    })
  }
}
