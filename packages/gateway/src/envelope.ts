import { z } from 'zod'
import { TIERS, type Tier } from './catalog/tiers'
import { fail } from './errors'

export const NAMESPACE_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+){0,4}$/
// Metadata is limited to 2 KB.
const METADATA_MAX_BYTES = 2048
// Long enough for a UUID with a prefix. Short enough to index.
const REQUEST_ID_MAX_LENGTH = 200
// Printable ASCII with no spaces. Keeps ids safe to log and to put in headers.
const REQUEST_ID_FORMAT = /^[\x21-\x7E]+$/
// Long enough for a sentence or two. Short enough for a log table column.
const PURPOSE_MAX_LENGTH = 500
// Control characters U+0000 to U+001F and U+007F, except tab, newline and carriage return.
const PURPOSE_FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
const NATIVE_KEYS = new Set(['envelope_version', 'namespace', 'tier', 'model', 'request_id', 'purpose', 'input', 'metadata'])
// Fields callers often put at the top level by mistake, and where they belong.
const MISPLACED_KEYS: Record<string, string> = {
  stream: 'input.stream',
  temperature: 'input.temperature',
  max_output_tokens: 'input.max_output_tokens',
  max_tokens: 'input.max_output_tokens', // The native name differs from the OpenAI name.
  messages: 'input.messages',
}
const NATIVE_INPUT_KEYS = new Set(['messages', 'max_output_tokens', 'temperature', 'stream'])
const DOCS = 'See docs/envelope.md'

export interface RunRequest {
  namespace: string
  tier: Tier | null
  model: string | null
  requestId: string
  purpose: string | null
  messages: { role: string; content: unknown }[]
  maxOutputTokens: number | null
  temperature: number | null
  stream: boolean
  metadata: Record<string, unknown> | null
  /** Allow-listed OpenAI fields sent to the provider unchanged. */
  passthrough: Record<string, unknown>
}

const message = z.object({ role: z.string().min(1), content: z.unknown() }).loose()
const messages = z.array(message.refine((m) => Object.hasOwn(m, 'content'))).min(1)

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function checkNamespace(ns: unknown): string {
  if (typeof ns !== 'string' || ns === '') {
    throw fail('namespace_missing', 'The request has no namespace.', `Set "namespace" (or the X-GW-Namespace header) to a registered name like "billing.invoice-summary". ${DOCS}`)
  }
  if (!NAMESPACE_PATTERN.test(ns)) {
    throw fail('envelope_invalid', `Namespace "${ns}" has a bad format.`, 'Use 1 to 5 parts of lowercase letters, digits, or hyphens, joined by dots.')
  }
  return ns
}

function checkTierOrModel(tier: unknown, model: unknown): { tier: Tier | null; model: string | null } {
  const hasTier = tier !== undefined && tier !== null && tier !== ''
  const hasModel = model !== undefined && model !== null && model !== ''
  if (hasTier && hasModel) throw fail('tier_and_model_both_set', 'Both "tier" and "model" are set.', 'Set exactly one. Use "tier" unless you must pin one model.')
  if (!hasTier && !hasModel) throw fail('envelope_invalid', 'Neither "tier" nor "model" is set.', `Set "tier" to one of: ${TIERS.join(', ')}.`)
  if (hasTier) {
    if (!TIERS.includes(tier as Tier)) throw fail('tier_unknown', `Tier "${String(tier)}" does not exist.`, `Use one of: ${TIERS.join(', ')}.`)
    return { tier: tier as Tier, model: null }
  }
  if (typeof model !== 'string') throw fail('envelope_invalid', '"model" must be a string.', 'Use a catalog model ID from GET /v1/models.')
  return { tier: null, model }
}

function checkRequestId(id: unknown): string {
  if (typeof id !== 'string' || id.length < 1 || id.length > REQUEST_ID_MAX_LENGTH) {
    throw fail('envelope_invalid', 'The request has no valid request_id.', 'Set "request_id" (or the X-GW-Request-Id header) to a new UUID for every call.')
  }
  if (!REQUEST_ID_FORMAT.test(id)) {
    throw fail('envelope_invalid', 'The request_id has characters that are not allowed.', 'Use printable ASCII with no spaces, such as a UUID.')
  }
  return id
}

function checkPurpose(p: unknown): string | null {
  if (p === undefined || p === null) return null
  if (typeof p !== 'string') throw fail('envelope_invalid', '"purpose" must be a string.', DOCS)
  if (p.length > PURPOSE_MAX_LENGTH) {
    throw fail('envelope_invalid', `"purpose" is longer than ${PURPOSE_MAX_LENGTH} characters.`, `Shorten "purpose" to ${PURPOSE_MAX_LENGTH} characters or fewer.`)
  }
  if (PURPOSE_FORBIDDEN.test(p)) {
    throw fail('envelope_invalid', '"purpose" has control characters.', 'Remove control characters from "purpose". Tab, newline and carriage return are allowed.')
  }
  return p
}

function checkMessages(v: unknown): RunRequest['messages'] {
  const r = messages.safeParse(v)
  if (!r.success) throw fail('envelope_invalid', 'The messages list is missing or empty.', 'Send at least one message with a "role" and "content".')
  return r.data
}

function optionalNumber(v: unknown, name: string): number | null {
  if (v === undefined || v === null) return null
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw fail('envelope_invalid', `"${name}" must be a number, 0 or more.`, DOCS)
  return v
}

export function parseNative(body: unknown): RunRequest {
  if (!isObject(body)) throw fail('envelope_invalid', 'The body is not a JSON object.', `Send a JSON envelope. ${DOCS}`)
  if (body.envelope_version !== '1') throw fail('envelope_invalid', 'envelope_version must be "1".', 'Set "envelope_version": "1".')
  for (const k of Object.keys(body)) {
    if (NATIVE_KEYS.has(k)) continue
    if (Object.hasOwn(MISPLACED_KEYS, k)) throw fail('envelope_invalid', `Unknown top-level field "${k}".`, `Move "${k}" to "${MISPLACED_KEYS[k]}".`)
    throw fail('envelope_invalid', `Unknown field "${k}".`, `Allowed fields: ${[...NATIVE_KEYS].join(', ')}.`)
  }
  const namespace = checkNamespace(body.namespace)
  const { tier, model } = checkTierOrModel(body.tier, body.model)
  const requestId = checkRequestId(body.request_id)
  if (!isObject(body.input)) throw fail('envelope_invalid', '"input" is missing.', 'Send "input": { "messages": [...] }.')
  for (const k of Object.keys(body.input)) {
    if (!NATIVE_INPUT_KEYS.has(k)) throw fail('envelope_invalid', `Unknown field "input.${k}".`, `Allowed input fields: ${[...NATIVE_INPUT_KEYS].join(', ')}.`)
  }
  const msgs = checkMessages(body.input.messages)
  let metadata: Record<string, unknown> | null = null
  if (body.metadata !== undefined && body.metadata !== null) {
    if (!isObject(body.metadata)) throw fail('envelope_invalid', '"metadata" must be an object.', DOCS)
    if (new TextEncoder().encode(JSON.stringify(body.metadata)).length > METADATA_MAX_BYTES) {
      throw fail('envelope_invalid', '"metadata" is larger than 2 KB.', 'Send less metadata. Keep IDs, drop text.')
    }
    metadata = body.metadata
  }
  const purpose = checkPurpose(body.purpose)
  return {
    namespace, tier, model, requestId,
    purpose,
    messages: msgs,
    maxOutputTokens: optionalNumber(body.input.max_output_tokens, 'input.max_output_tokens'),
    temperature: optionalNumber(body.input.temperature, 'input.temperature'),
    stream: body.input.stream === true,
    metadata, passthrough: {},
  }
}

// Only these fields reach the provider. OpenAI SDKs send extra fields, so
// unknown keys are dropped, not rejected. A caller must not be able to send
// provider routing fields (models, provider, route, plugins, transforms),
// because they can send the call to a model the gateway did not choose.
const OPENAI_PASSTHROUGH = [
  'top_p', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format', 'stop', 'seed',
  'presence_penalty', 'frequency_penalty', 'logit_bias', 'logprobs', 'top_logprobs', 'user', 'reasoning_effort',
] as const

/** The app and the model choice a key implies: set only when the key allows exactly one of them. */
export function openAIDefaults(token: { allowedNamespaces: string[]; allowedTiers: string[] | null; allowedModels: string[] | null }): { namespace?: string; tier?: string } {
  const ns = token.allowedNamespaces.length === 1 && !token.allowedNamespaces[0]!.includes('*') ? token.allowedNamespaces[0] : undefined
  const tiers = token.allowedTiers ?? []
  const tier = (tiers.length === 1 && token.allowedModels === null) ? tiers[0] : undefined
  const out: { namespace?: string; tier?: string } = {}
  if (ns !== undefined) out.namespace = ns
  if (tier !== undefined) out.tier = tier
  return out
}

export function parseOpenAI(body: unknown, header: (name: string) => string | undefined, defaults: { namespace?: string; tier?: string } = {}): RunRequest {
  if (!isObject(body)) throw fail('envelope_invalid', 'The body is not a JSON object.', 'Send an OpenAI chat completions body.')
  // Apps that only know an OpenAI key and address send none of the X-GW headers, so the key's own limits fill them in.
  const namespace = checkNamespace(header('X-GW-Namespace') || defaults.namespace)
  // A tier wins over the model. SDKs always send some model name, so the model field is ignored when a tier is set.
  const tierName = header('X-GW-Tier') || defaults.tier
  // A model choice name in the model field ("model": "fast-smart") works too: many apps only have a model box.
  const modelIsTier = typeof body.model === 'string' && TIERS.includes(body.model as Tier)
  const { tier, model } = tierName ? checkTierOrModel(tierName, null) : modelIsTier ? checkTierOrModel(body.model, null) : checkTierOrModel(null, body.model)
  const requestIdHeader = header('X-GW-Request-Id')
  const requestId = requestIdHeader ? checkRequestId(requestIdHeader) : `auto-${crypto.randomUUID()}`
  const passthrough: Record<string, unknown> = {}
  for (const k of OPENAI_PASSTHROUGH) if (Object.hasOwn(body, k)) passthrough[k] = body[k]
  return {
    namespace, tier, model, requestId,
    purpose: checkPurpose(header('X-GW-Purpose') || null),
    messages: checkMessages(body.messages),
    maxOutputTokens: optionalNumber(body.max_completion_tokens ?? body.max_tokens, 'max_tokens'),
    temperature: optionalNumber(body.temperature, 'temperature'),
    stream: body.stream === true,
    metadata: null, passthrough,
  }
}
