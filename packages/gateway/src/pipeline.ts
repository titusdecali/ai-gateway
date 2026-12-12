import { blockedByCaps, checkBudgets, loadCapRules } from './budgets'
import { costOf, type Usage } from './cost'
import type { CatalogModelRow, Db } from './db/types'
import type { RunRequest } from './envelope'
import type { EmailSender } from './email/types'
import { describeError, errorBody, fail, GatewayError } from './errors'
import { newLogDraft, writeLog, type LogDraft } from './logs'
import { ProviderError, type ProviderAdapter, type ProviderResult } from './providers/types'
import { releaseRequestId, reserveRequestId } from './request-ids'
import { routeFor, usableKeys } from './routing'
import { isReservedNamespace } from './rules/admin'
import { runRules } from './rules/run'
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
  /** Sends alert email. Null when no email provider is set up. */
  email: EmailSender | null
  /** Base URL of this gateway, used for links in email and the sign-in return address. PUBLIC_URL, or the address saved on the Settings page. */
  publicUrl: string | null
  /** PUBLIC_URL only. The cross-site check and secure cookies trust this and never a saved address, so a wrong saved address cannot lock anyone out. */
  serverUrl?: string | null
  /** The Settings page's saved email, address, and sign-in. When set, each request puts them into these deps. */
  site?: import('./site').SiteSource
  /** The From address of emails the gateway sends. Null when it is not set. */
  emailFrom: string | null
  /** OIDC sign-in providers that are set up, by name. Absent or empty when none is. */
  oidc?: Record<string, import('./admin/oidc-types').OidcClient>
  /** Model-list sources for "Sync now". Absent means the real providers. The dev fake provider adds one. */
  catalogSources?: Record<string, import('./catalog/sources/types').CatalogSource>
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

function applyUsage(log: LogDraft, usage: Usage, model: CatalogModelRow) {
  const { costUsd, costSource } = costOf(usage, model)
  log.input_tokens = usage.inputTokens
  log.output_tokens = usage.outputTokens
  log.cached_tokens = usage.cachedTokens
  log.cost_usd = costUsd
  log.cost_source = costSource
}

// A key prefix shorter than this at the end of the text is left alone. Shorter matches would
// hit ordinary words, and 8 characters of a key are not enough to use it.
const MIN_KEY_PREFIX = 8

/** Removes the provider key from provider error text before it is stored, including a key cut off at the end. */
function scrub(text: string, apiKey: string): string {
  if (apiKey === '') return text
  let out = text.replaceAll(apiKey, '[provider key]')
  for (let n = Math.min(apiKey.length - 1, out.length); n >= MIN_KEY_PREFIX; n--) {
    if (out.endsWith(apiKey.slice(0, n))) { out = out.slice(0, out.length - n) + '[provider key]'; break }
  }
  return out
}

export async function handleCall(deps: Deps, authorization: string | undefined, parse: (token: AuthedToken) => RunRequest, shape: 'native' | 'openai'): Promise<Response> {
  const log = newLogDraft(deps.now())
  let reserved: { tokenId: string; requestId: string } | null = null
  // True once any attempt may have been billed, or the request may have been sent. The id then stays used.
  let mayHaveBilled = false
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
    const req = parse(token)
    Object.assign(log, { request_id: req.requestId, namespace: req.namespace, tier: req.tier, purpose: req.purpose, metadata: req.metadata })

    // 3. Is the namespace registered, and may this token use it and this tier.
    // Namespaces under `gateway` belong to the gateway itself, for example the judge calls of the rule block.
    const ns = isReservedNamespace(req.namespace) ? undefined : await deps.db.selectFrom('namespaces').select('name').where('name', '=', req.namespace).executeTakeFirst()
    if (!ns) throw fail('namespace_not_registered', `Namespace "${req.namespace}" is not registered.`, `Ask an admin to register '${req.namespace}'.`)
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

    // 3b. Budget caps. A rejected call is logged and does not use up its request_id.
    // One query reads the cap rules. Token caps cost a query only when the token has them.
    const capRules = await loadCapRules(deps.db)
    await checkBudgets(deps.db, token, req, log.time, capRules)

    // 4. Which model. Models whose provider or model cap is reached are left out.
    const keys = await usableKeys(deps.db, log.time)
    const blocked = await blockedByCaps(deps.db, log.time, capRules)
    const routed = await routeFor(deps.db, deps.providers, token, req, keys, blocked)
    if (routed.length === 0) {
      throw fail('no_model_available', req.tier ? `No active model fits tier "${req.tier}".` : 'No model is available.', 'Call GET /v1/tiers to see which tiers have a model. Ask an admin to add a provider key and approve models.')
    }

    // 4b. The rule block. Off by default: then this is one settings read. A blocked call is a
    // rejected log row and does not use up its request_id.
    // The request_id is reserved before the first judge call, so a repeated id never pays for a judge.
    // A call the rule block then rejects frees its id again, because nothing was sent to a provider.
    const reserve = async () => {
      if (reserved) return
      if (!(await reserveRequestId(deps.db, token.id, req.requestId, log.time))) {
        throw fail('request_id_reused', `request_id "${req.requestId}" was already used by this token in the last 24 hours.`, 'Send a new UUID as request_id for every call.')
      }
      reserved = { tokenId: token.id, requestId: req.requestId }
    }
    let ruled: Awaited<ReturnType<typeof runRules>>
    try {
      ruled = await runRules(deps, {
        namespace: req.namespace, purpose: req.purpose, messages: req.messages, maxOutputTokens: req.maxOutputTokens,
        candidates: routed, keys, log, blocked, beforeJudge: reserve,
      })
    } catch (e) {
      const held = reserved as { tokenId: string; requestId: string } | null // set inside `reserve`, which TypeScript cannot see
      if (e instanceof GatewayError && e.code === 'rule_blocked' && held) {
        await releaseRequestId(deps.db, held.tokenId, held.requestId).catch(() => {})
        reserved = null
      }
      throw e
    }
    const candidates = ruled.candidates
    const first = candidates[0]!

    // 5. Each request_id is used once per token per 24 hours. Rejected calls above do not use it up.
    await reserve()

    // 6. Call the provider. On a 5xx, 429, timeout, unusable answer, or a request the adapter cannot
    // translate, try the next candidate.
    let model = first
    let result: ProviderResult | undefined
    let lastError: ProviderError | undefined
    let apiKey = ''
    for (const candidate of candidates) {
      model = candidate
      const key = keys.get(candidate.provider)!
      Object.assign(log, { provider: candidate.provider, provider_key_label: key.label, model: candidate.id })
      try {
        apiKey = await decryptSecret(deps.masterKey, key)
      } catch (e) {
        // This key cannot be read. Skip the candidate. Nothing was sent, so nothing was billed.
        console.error(`gateway: could not read a provider key. ${describeError(e)}`)
        log.attempts.push({ model: candidate.id, provider: candidate.provider, status: 0, error: 'the gateway could not read this provider key' })
        continue
      }
      try {
        result = await deps.providers[candidate.provider]!.call({
          model: candidate.provider_model_id, messages: req.messages, maxOutputTokens: ruled.maxOutputTokens,
          temperature: req.temperature, stream: req.stream, passthrough: req.passthrough, timeouts: TIMEOUTS,
        }, apiKey, deps.fetch)
        // The provider did the work.
        mayHaveBilled = true
        log.attempts.push({ model: candidate.id, provider: candidate.provider, status: 200 })
        break
      } catch (e) {
        if (!(e instanceof ProviderError)) {
          // The request may have been sent.
          mayHaveBilled = true
          throw e
        }
        // The provider's own text stays in the log. It is not sent to the caller.
        log.attempts.push({ model: candidate.id, provider: candidate.provider, status: e.status, error: scrub(e.detail, apiKey), ...(e.status === 0 || e.answered ? { mayHaveBilled: true as const } : {}) })
        lastError = e
        if (e.status === 0 || e.answered) mayHaveBilled = true
        if (!e.retryable) break
      }
    }

    if (!result) {
      log.status = 'failed'
      const release = () => releaseRequestId(deps.db, token.id, req.requestId).catch((err: unknown) => { console.error(`gateway: could not free the request_id. ${describeError(err)}`) })
      if (!lastError) {
        // Every candidate was skipped because its key could not be read.
        await release()
        reserved = null
        throw fail('internal_error', 'The gateway hit an internal error.', 'Try again. If it keeps failing, tell an admin and give them the request_id.')
      }
      const e = lastError
      // The id is released only when no attempt can have been billed, so a retry with the same id is safe.
      if (!mayHaveBilled) {
        await release()
        reserved = null
      }
      const what = e.unsupported ? 'No model in this tier supports this request.'
        : e.answered ? 'The provider answered, but the answer could not be used.'
        : e.status === 0 ? 'The provider did not answer in time.'
        : `The provider returned HTTP ${e.status}.`
      throw fail('provider_error', what, mayHaveBilled
        ? 'Send a new request_id to try again. A provider may have charged for this attempt.'
        : e.unsupported
          ? 'Use another tier, or name a model that supports it. GET /v1/models lists the models this token may use.'
          : 'Try again. If it keeps failing, check the provider status page or the call log.')
    }

    // 7. Answer and log.
    if (result.kind === 'stream') {
      const streamed = model
      const streamKey = apiKey
      deps.defer(result.done.then(async ({ usage, end, detail }) => {
        applyUsage(log, usage, streamed)
        if (end === 'complete') log.status = 'ok'
        else if (end === 'client_gone') log.status = 'aborted'
        else {
          log.status = 'failed'
          log.error_code = 'provider_error'
          log.attempts[log.attempts.length - 1] = { model: streamed.id, provider: streamed.provider, status: 200, error: scrub(detail ?? 'the stream failed', streamKey) }
        }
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
    // After a provider may have been reached, the request_id stays used, so the caller needs a new one.
    const err = e instanceof GatewayError ? e : fail('internal_error', 'The gateway hit an internal error.', mayHaveBilled
      ? 'Send a new request_id to try again. A provider may have charged for this attempt. If it keeps failing, tell an admin.'
      : 'Try again. If it keeps failing, tell an admin and give them the request_id.')
    if (!(e instanceof GatewayError)) {
      // Print the error name and message only. Never the request body, a token, or a key.
      console.error(`gateway: internal error. ${describeError(e)}`)
      log.status = 'failed'
      // No provider was reached, so nothing was billed. Free the id so the caller can try again with it.
      const held = reserved as { tokenId: string; requestId: string } | null
      if (held && !mayHaveBilled) {
        await releaseRequestId(deps.db, held.tokenId, held.requestId).catch(() => {})
      }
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
