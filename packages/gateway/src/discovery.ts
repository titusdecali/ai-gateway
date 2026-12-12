import { TIERS } from './catalog/tiers'
import type { CatalogModelRow } from './db/types'
import { NAMESPACE_PATTERN } from './envelope'
import { describeError, errorBody, fail, GatewayError } from './errors'
import type { Deps } from './pipeline'
import { GLOBAL_NAMESPACE, tierPlan, usableKeys, usableModels } from './routing'
import { authenticate, namespaceAllowed, type AuthedToken } from './tokens'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/**
 * Runs a discovery handler and turns a GatewayError into the normal error answer.
 * These endpoints are not AI calls, so they write no call log row.
 */
async function answer(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof GatewayError) return json(errorBody(e), e.status)
    console.error(`gateway: internal error in discovery. ${describeError(e)}`)
    const err = fail('internal_error', 'The gateway hit an internal error.', 'Try again. If it keeps failing, tell an admin.')
    return json(errorBody(err), err.status)
  }
}

function modalities(text: string): string[] {
  try {
    const v: unknown = JSON.parse(text)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}

async function usableFor(deps: Deps, token: AuthedToken): Promise<CatalogModelRow[]> {
  return usableModels(deps.db, deps.providers, token, await usableKeys(deps.db, deps.now()))
}

/** GET /v1/models: the models this token may use now. The outer shape is the OpenAI list format. */
export function listModels(deps: Deps, authorization: string | undefined): Promise<Response> {
  return answer(async () => {
    const token = await authenticate(deps.db, authorization, deps.now())
    let models = await usableFor(deps, token)
    // A token limited to tiers cannot name a model. Show it only the models its tiers route to now.
    const canPin = token.allowedTiers === null || token.allowedModels !== null
    if (!canPin) {
      const reachable = new Map<string, CatalogModelRow>()
      for (const tier of TIERS) {
        if (!token.allowedTiers!.includes(tier)) continue
        for (const m of await tierPlan(deps.db, models, tier, GLOBAL_NAMESPACE)) reachable.set(m.id, m)
      }
      models = [...reachable.values()]
    }
    models.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    // Apps that only have a model box can pick a model choice here.
    const tiers = TIERS.filter((t) => token.allowedTiers === null || token.allowedTiers.includes(t))
    return json({
      object: 'list',
      data: [
        ...tiers.map((t) => ({ id: t, object: 'model', owned_by: 'gateway', is_tier: true })),
        ...models.map((m) => ({
          id: m.id, object: 'model', owned_by: m.provider, provider: m.provider, context_window: m.context_window,
          input_price: m.input_price, output_price: m.output_price, cached_input_price: m.cached_input_price, is_free: m.is_free === 1,
          modalities: modalities(m.modalities),
          quality: m.quality, quality_source: m.quality_source, speed: m.speed, speed_source: m.speed_source,
          can_pin: canPin, is_tier: false,
        })),
      ],
    })
  })
}

/** GET /v1/tiers: each tier the token may use, the model it routes to now, and its fallbacks. */
export function listTiers(deps: Deps, authorization: string | undefined, namespace: string | undefined): Promise<Response> {
  return answer(async () => {
    const token = await authenticate(deps.db, authorization, deps.now())
    if (namespace !== undefined) {
      if (!NAMESPACE_PATTERN.test(namespace)) throw fail('envelope_invalid', 'The namespace query value is not a valid namespace.', 'Use a dotted name such as billing.invoice-summary.')
      const ns = await deps.db.selectFrom('namespaces').select('name').where('name', '=', namespace).executeTakeFirst()
      if (!ns) throw fail('namespace_not_registered', `Namespace "${namespace}" is not registered.`, `Ask an admin to register '${namespace}'.`)
      if (!namespaceAllowed(token.allowedNamespaces, namespace)) throw fail('token_scope_denied', `This token may not use namespace "${namespace}".`, `Allowed namespaces: ${token.allowedNamespaces.join(', ') || 'none'}.`)
    }
    const usable = await usableFor(deps, token)
    const tiers = []
    for (const tier of TIERS) {
      if (token.allowedTiers !== null && !token.allowedTiers.includes(tier)) continue
      const [pick, ...fallbacks] = await tierPlan(deps.db, usable, tier, namespace ?? GLOBAL_NAMESPACE)
      tiers.push({ tier, model: pick?.id ?? null, fallbacks: fallbacks.map((m) => m.id) })
    }
    return json({ namespace: namespace ?? null, tiers })
  })
}
