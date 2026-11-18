import type { Usage } from '../cost'
import { ERROR_DETAIL_MAX, readBody, timedFetch, UNUSABLE_ANSWER_STATUS } from './http'
import { pipeSSE, type LineResult } from './sse'
import { ProviderError, type ProviderAdapter, type ProviderRequest } from './types'

const BASE_URL = 'https://api.anthropic.com/v1'
// The API version this adapter was written against (docs read 2026-11-18). This version rejects
// `temperature`, `top_p`, and `top_k` with a 400 on every model, so the adapter never sends them.
const API_VERSION = '2026-10-21'
// The Messages API requires max_tokens. Used when the caller sets no limit. 4096 is within every
// current Claude model's output limit.
const DEFAULT_MAX_TOKENS = 4096

// A request this adapter cannot translate is refused before any network call. The error is marked
// `unsupported`, so a tier call moves on to the next model.
const unsupported = (what: string) =>
  new ProviderError(400, `The gateway's Anthropic adapter supports text content only. Not supported: ${what}. Use a model from another provider for this request.`, false, true)

const num = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0)

type Block = { type: 'text'; text: string }

/** Message content as Anthropic accepts it: a string, or text blocks. */
function textContent(content: unknown): string | Block[] {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => {
      const p = part as { type?: unknown; text?: unknown }
      if (p?.type !== 'text' || typeof p.text !== 'string') throw unsupported('a message part that is not text')
      return { type: 'text', text: p.text }
    })
  }
  throw unsupported('message content that is not a string or a list of text parts')
}

const flat = (content: string | Block[]) => (typeof content === 'string' ? content : content.map((b) => b.text).join(''))

function buildBody(req: ProviderRequest): Record<string, unknown> {
  for (const field of ['tools', 'tool_choice', 'response_format']) {
    if (req.passthrough[field] !== undefined) throw unsupported(field)
  }
  const system: string[] = []
  const messages: { role: 'user' | 'assistant'; content: string | Block[] }[] = []
  for (const m of req.messages) {
    if (m.role === 'system' || m.role === 'developer') system.push(flat(textContent(m.content)))
    else if (m.role === 'user' || m.role === 'assistant') messages.push({ role: m.role, content: textContent(m.content) })
    else throw unsupported(`a message with role "${m.role}"`)
  }
  if (messages.length === 0) throw unsupported('a request with no user message')
  const body: Record<string, unknown> = { model: req.model, max_tokens: req.maxOutputTokens ?? DEFAULT_MAX_TOKENS, stream: req.stream, messages }
  if (system.length > 0) body.system = system.join('\n\n')
  const stop = req.passthrough.stop
  if (typeof stop === 'string') body.stop_sequences = [stop]
  else if (Array.isArray(stop)) {
    const list = stop.filter((s) => typeof s === 'string')
    if (list.length > 0) body.stop_sequences = list
  }
  return body
}

// Anthropic's stop reasons, as OpenAI finish reasons. An unknown reason is passed on unchanged.
const FINISH: Record<string, string> = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', tool_use: 'tool_calls',
  refusal: 'content_filter', model_context_window_exceeded: 'length',
}
const finishReason = (stop: unknown): string | null => (typeof stop === 'string' ? FINISH[stop] ?? stop : null)

/** `input_tokens` leaves out cached tokens. The gateway's input count includes them, like the OpenAI format. */
function usageOf(u: Record<string, unknown>): Usage {
  // Cache-write tokens are billed above the input price. This adapter sends no cache_control, so that count is 0 today.
  const cached = num(u.cache_read_input_tokens)
  return { inputTokens: num(u.input_tokens) + cached + num(u.cache_creation_input_tokens), outputTokens: num(u.output_tokens), cachedTokens: cached, reportedCostUsd: null }
}

const openAIUsage = (u: Usage) => ({
  prompt_tokens: u.inputTokens, completion_tokens: u.outputTokens, total_tokens: u.inputTokens + u.outputTokens,
  prompt_tokens_details: { cached_tokens: u.cachedTokens },
})

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {})

/** Turns Anthropic stream events into OpenAI-format chunks. */
function streamReader(): { onLine: (line: string) => LineResult; onEnd: () => LineResult; usage: () => Usage } {
  let id = ''
  let model = ''
  let start: Record<string, unknown> = {}
  let outputTokens = 0
  let stop: unknown = null
  let stopped = false
  const usage = (): Usage => ({ ...usageOf(start), outputTokens })
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  return {
    usage,
    // Anthropic's stream is finished only at message_stop. A clean close before it is a cut-off stream.
    onEnd: (): LineResult => (stopped ? { out: '' } : { error: 'the stream ended before message_stop' }),
    onLine(line) {
      // `event:` lines, comments, and blank lines carry nothing the data line does not.
      if (!line.startsWith('data:')) return { out: '' }
      let event: Record<string, unknown>
      try { event = record(JSON.parse(line.slice(5))) } catch { return { out: '' } }
      switch (event.type) {
        case 'message_start': {
          const message = record(event.message)
          id = typeof message.id === 'string' ? message.id : ''
          model = typeof message.model === 'string' ? message.model : ''
          start = record(message.usage)
          outputTokens = num(start.output_tokens)
          return { out: chunk({ role: 'assistant', content: '' }, null) }
        }
        case 'content_block_delta': {
          const delta = record(event.delta)
          return { out: delta.type === 'text_delta' && typeof delta.text === 'string' ? chunk({ content: delta.text }, null) : '' }
        }
        case 'message_delta': {
          // The counts in message_delta are totals so far, not additions.
          const u = record(event.usage)
          if (u.output_tokens !== undefined) outputTokens = num(u.output_tokens)
          stop = record(event.delta).stop_reason ?? stop
          return { out: '' }
        }
        case 'message_stop':
          stopped = true
          return { out: chunk({}, finishReason(stop) ?? 'stop') + `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [], usage: openAIUsage(usage()) })}\n\ndata: [DONE]\n\n` }
        case 'error': {
          const err = record(event.error)
          return { error: `${typeof err.type === 'string' ? err.type : 'error'}: ${typeof err.message === 'string' ? err.message : 'no message'}` }
        }
        default:
          return { out: '' }
      }
    },
  }
}

/** Adapter for Anthropic's Messages API. Answers are returned in the OpenAI format. */
export const anthropic: ProviderAdapter = {
  id: 'anthropic',
  async call(req, apiKey, fetchFn) {
    const body = buildBody(req)
    const { res, stop } = await timedFetch(fetchFn, `${BASE_URL}/messages`, {
      method: 'POST',
      // Anthropic's docs also accept "Authorization: Bearer". x-api-key is the long-standing header and works on every API version.
      headers: { 'x-api-key': apiKey, 'anthropic-version': API_VERSION, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, req.stream ? req.timeouts.firstByteMs : req.timeouts.totalMs)
    try {
      if (!res.ok) throw new ProviderError(res.status, (await readBody(res)).slice(0, ERROR_DETAIL_MAX))
      if (req.stream) {
        if (!res.body) throw new ProviderError(0, 'provider sent no stream body')
        const reader = streamReader()
        const { stream, done } = pipeSSE(res.body, { idleTimeoutMs: req.timeouts.idleMs, onLine: reader.onLine, usage: reader.usage, onEnd: reader.onEnd })
        return { kind: 'stream', body: stream, done }
      }
      const raw = await readBody(res)
      let parsed: unknown
      try { parsed = JSON.parse(raw) } catch { throw new ProviderError(UNUSABLE_ANSWER_STATUS, 'invalid JSON in provider answer', true) }
      const message = record(parsed)
      if (message.type !== 'message' || !Array.isArray(message.content)) throw new ProviderError(UNUSABLE_ANSWER_STATUS, 'provider answer is not a message', true)
      const text = (message.content as unknown[]).map((b) => { const block = record(b); return block.type === 'text' && typeof block.text === 'string' ? block.text : '' }).join('')
      const usage = usageOf(record(message.usage))
      const finish = finishReason(message.stop_reason)
      return {
        kind: 'json', text, finishReason: finish, usage,
        json: {
          id: message.id, object: 'chat.completion', model: message.model,
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finish }],
          usage: openAIUsage(usage),
        },
      }
    } finally {
      stop()
    }
  },
}
