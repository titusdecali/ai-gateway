import { rankForTier } from './catalog/tiers'
import { costOf, type Usage } from './cost'
import type { CatalogModelRow, Db, ProviderKeyRow } from './db/types'
import type { RunRequest } from './envelope'
import { describeError, errorBody, fail, GatewayError } from './errors'
import { newLogDraft, writeLog, type LogDraft } from './logs'
import { ProviderError, type ProviderAdapter } from './providers/types'
import { releaseRequestId, reserveRequestId } from './request-ids'
import { authenticate, namespaceAllowed, type AuthedToken } from './tokens'
import { decryptSecret, type MasterKey } from './vault'

export interface Deps {
  db: Db
  masterKey: MasterKey
  fetch: typeof fetch
  now: () => number
  providers: Record<string, ProviderAdapter>
  /** Keeps work alive after the response is returned. On Workers this is ctx.waitUntil. */
  defer: (p: Promise<unknown>) => void
}

// Non-streamed call: the whole answer. A long answer from a large model can take over a minute.
const TOTAL_TIMEOUT_MS = 120_000
// Streamed call: the wait for the provider to start answering.
const FIRST_BYTE_TIMEOUT_MS = 60_000
// Streamed call: the longest gap between two chunks. A reasoning model can pause for tens of seconds.
const STREAM_IDLE_TIMEOUT_MS = 90_000
export const TIMEOUTS = { totalMs: TOTAL_TIMEOUT_MS, firstByteMs: FIRST_BYTE_TIMEOUT_MS, idleMs: STREAM_IDLE_TIMEOUT_MS }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** One usable key per provider. An active key wins over a draining key. Retired keys are never used. */
async function usableKeys(db: Db): Promise<Map<string, ProviderKeyRow>> {
  const rows = await db.selectFrom('provider_keys').selectAll().where('status', 'in', ['active', 'draining']).orderBy('created_at', 'desc').execute()
  const byProvider = new Map<string, ProviderKeyRow>()
  for (const r of rows) {
    const have = byProvider.get(r.provider)
    if (!have || (have.status === 'draining' && r.status === 'active')) byProvider.set(r.provider, r)
  }
  return byProvider
}

async function pickCandidates(deps: Deps, token: AuthedToken, req: RunRequest, keys: Map<string, ProviderKeyRow>): Promise<CatalogModelRow[]> {
  const active = await deps.db.selectFrom('catalog_models').selectAll().where('status', '=', 'active').execute()
  const usable = active.filter((m) =>
    keys.has(m.provider) && Object.hasOwn(deps.providers, m.provider) &&
    (token.allowedModels === null || token.allowedModels.includes(m.id)))
  if (req.model !== null) {
    const pinned = usable.find((m) => m.id === req.model)
    if (!pinned) throw fail('model_not_allowed', `Model "${req.model}" is not available to this token.`, 'Call GET /v1/models to list the models this token may use.')
    return [pinned]
  }
  return rankForTier(usable, req.tier!)
}

function applyUsage(log: LogDraft, usage: Usage, model: CatalogModelRow) {
  const { costUsd, costSource } = costOf(usage, model)
  log.input_tokens = usage.inputTokens
  log.output_tokens = usage.outputTokens
  log.cached_tokens = usage.cachedTokens
  log.cost_usd = costUsd
  log.cost_source = costSource
}

export async function handleCall(deps: Deps, authorization: string | undefined, parse: () => RunRequest, shape: 'native' | 'openai'): Promise<Response> {
  const log = newLogDraft(deps.now())
  try {
    // 1. Who is calling. Expired tokens still name their actor in the log.
    let token: AuthedToken
    try {
      token = await authenticate(deps.db, authorization, log.time)
    } catch (e) {
      if (e instanceof GatewayError && e.code === 'token_expired') {
        const expired = await authenticate(deps.db, authorization, 0)
        Object.assign(log, { token_id: expired.id, actor_type: expired.actorType, actor_id: expired.actorId, owner_id: expired.ownerId })
      }
      throw e
    }
    Object.assign(log, { token_id: token.id, actor_type: token.actorType, actor_id: token.actorId, owner_id: token.ownerId })

    // 2. What they ask for.
    const req = parse()
    Object.assign(log, { request_id: req.requestId, namespace: req.namespace, tier: req.tier, purpose: req.purpose, metadata: req.metadata })

    // 3. Is the namespace registered, and may this token use it and this tier.
    const ns = await deps.db.selectFrom('namespaces').select('name').where('name', '=', req.namespace).executeTakeFirst()
    if (!ns) throw fail('namespace_not_registered', `Namespace "${req.namespace}" is not registered.`, `Ask an admin to register '${req.namespace}' at /admin/namespaces`)
    if (!namespaceAllowed(token.allowedNamespaces, req.namespace)) {
      throw fail('token_scope_denied', `This token may not use namespace "${req.namespace}".`, `Allowed namespaces: ${token.allowedNamespaces.join(', ') || 'none'}. Ask an admin for a token with this namespace.`)
    }
    if (req.tier !== null && token.allowedTiers !== null && !token.allowedTiers.includes(req.tier)) {
      throw fail('token_scope_denied', `This token may not use tier "${req.tier}".`, `Allowed tiers: ${token.allowedTiers.join(', ')}.`)
    }

    // A token limited to some tiers may pin a model only when it has a model list.
    // A model outside that list is refused later as model_not_allowed.
    if (req.model !== null && token.allowedTiers !== null && token.allowedModels === null) {
      throw fail('token_scope_denied', `This token is limited to tiers and may not pin model "${req.model}".`, `Use one of the allowed tiers: ${token.allowedTiers.join(', ')}. To pin a model, ask an admin to add it to the token's allowed models.`)
    }

    // 4. Which model.
    const keys = await usableKeys(deps.db)
    const candidates = await pickCandidates(deps, token, req, keys)

    const model = candidates[0]
    if (!model) {
      throw fail('no_model_available', req.tier ? `No active model fits tier "${req.tier}".` : 'No model is available.', 'Ask an admin to add a provider key and approve models at /admin/models.')
    }

    // 5. Each request_id is used once per token per 24 hours. Rejected calls above do not use it up.
    if (!(await reserveRequestId(deps.db, token.id, req.requestId, log.time))) {
      throw fail('request_id_reused', `request_id "${req.requestId}" was already used by this token in the last 24 hours.`, 'Send a new UUID as request_id for every call.')
    }
    const key = keys.get(model.provider)!
    Object.assign(log, { provider: model.provider, provider_key_label: key.label, model: model.id })

    // 6. Call the provider. Plan 2 adds fallback to the next candidate here.
    const apiKey = await decryptSecret(deps.masterKey, key)
    let result
    try {
      result = await deps.providers[model.provider]!.call({
        model: model.provider_model_id, messages: req.messages, maxOutputTokens: req.maxOutputTokens,
        temperature: req.temperature, stream: req.stream, passthrough: req.passthrough, timeouts: TIMEOUTS,
      }, apiKey, deps.fetch)
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e
      // The provider's own text stays in the log. It is not sent to the caller.
      log.attempts.push({ model: model.id, provider: model.provider, status: e.status, error: apiKey === '' ? e.detail : e.detail.replaceAll(apiKey, '[provider key]') })
      log.status = 'failed'
      // The id is released only when the provider clearly did not do the work: it returned an HTTP error
      // status or an error object. Status 0 (timeout, dropped connection) and a 200 answer that could not
      // be used (e.answered) keep the id reserved, because the provider may have billed the call.
      if (e.status !== 0 && !e.answered) await releaseRequestId(deps.db, token.id, req.requestId)
      if (e.answered) {
        throw fail('provider_error', 'The provider answered, but the answer could not be used.', 'Send a new request_id to try again. The provider may have charged for the first attempt.')
      }
      throw fail('provider_error', e.status === 0 ? 'The provider did not answer in time.' : `The provider returned HTTP ${e.status}.`, 'Try again. If it keeps failing, check the provider status page or the call log.')
    }
    log.attempts.push({ model: model.id, provider: model.provider, status: 200 })

    // 7. Answer and log.
    if (result.kind === 'stream') {
      deps.defer(result.done.then(async ({ usage, end }) => {
        applyUsage(log, usage, model)
        log.status = end === 'complete' ? 'ok' : 'aborted'
        await writeLog(deps.db, log, deps.now())
      }).catch((err: unknown) => { console.error(`gateway: could not write the log row for a streamed call. ${describeError(err)}`) }))
      return new Response(result.body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-gw-model': model.id } })
    }
    applyUsage(log, result.usage, model)
    log.status = 'ok'
    // The provider has answered and may have billed the work. A failed log write must not
    // turn that answer into an error, and there is no second write attempt.
    try {
      await writeLog(deps.db, log, deps.now())
    } catch (writeErr) {
      console.error(`gateway: could not write the log row. ${describeError(writeErr)}`)
    }
    if (shape === 'openai') return new Response(JSON.stringify(result.json), { headers: { 'content-type': 'application/json', 'x-gw-model': model.id } })
    return json({
      request_id: req.requestId, model: model.id, provider: model.provider,
      output: { text: result.text, finish_reason: result.finishReason },
      usage: { input_tokens: log.input_tokens, output_tokens: log.output_tokens, cached_tokens: log.cached_tokens, cost_usd: log.cost_usd, cost_source: log.cost_source },
    })
  } catch (e) {
    const err = e instanceof GatewayError ? e : fail('internal_error', 'The gateway hit an internal error.', 'Try again. If it keeps failing, tell an admin and give them the request_id.')
    if (!(e instanceof GatewayError)) {
      // Print the error name and message only. Never the request body, a token, or a key.
      console.error(`gateway: internal error. ${describeError(e)}`)
      log.status = 'failed'
    }
    log.error_code = err.code
    try {
      await writeLog(deps.db, log, deps.now())
    } catch (writeErr) {
      // The caller still gets the error response when the log write fails.
      console.error(`gateway: could not write the log row. ${describeError(writeErr)}`)
    }
    return json(errorBody(err), err.status)
  }
}
