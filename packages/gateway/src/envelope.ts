import { z } from 'zod'
import { TIERS, type Tier } from './catalog/tiers'
import { fail } from './errors'

const NAMESPACE = /^[a-z0-9-]+(\.[a-z0-9-]+){0,4}$/
// The brief sets 2 KB for metadata.
const METADATA_MAX_BYTES = 2048
// Long enough for a UUID with a prefix. Short enough to index.
const REQUEST_ID_MAX_LENGTH = 200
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
  if (!NAMESPACE.test(ns)) {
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
  return id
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
  if (body.purpose !== undefined && body.purpose !== null && typeof body.purpose !== 'string') throw fail('envelope_invalid', '"purpose" must be a string.', DOCS)
  return {
    namespace, tier, model, requestId,
    purpose: (body.purpose as string | undefined) ?? null,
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

export function parseOpenAI(body: unknown, header: (name: string) => string | undefined): RunRequest {
  if (!isObject(body)) throw fail('envelope_invalid', 'The body is not a JSON object.', 'Send an OpenAI chat completions body.')
  const namespace = checkNamespace(header('X-GW-Namespace'))
  const tierHeader = header('X-GW-Tier')
  // A tier header wins. SDKs always send some model name, so the model field is ignored when a tier is set.
  const { tier, model } = tierHeader ? checkTierOrModel(tierHeader, null) : checkTierOrModel(null, body.model)
  const requestId = checkRequestId(header('X-GW-Request-Id'))
  const passthrough: Record<string, unknown> = {}
  for (const k of OPENAI_PASSTHROUGH) if (Object.hasOwn(body, k)) passthrough[k] = body[k]
  return {
    namespace, tier, model, requestId,
    purpose: header('X-GW-Purpose') || null,
    messages: checkMessages(body.messages),
    maxOutputTokens: optionalNumber(body.max_completion_tokens ?? body.max_tokens, 'max_tokens'),
    temperature: optionalNumber(body.temperature, 'temperature'),
    stream: body.stream === true,
    metadata: null, passthrough,
  }
}
