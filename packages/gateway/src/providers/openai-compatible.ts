import { readUsage } from '../cost'
import { ERROR_DETAIL_MAX, readBody, timedFetch, UNUSABLE_ANSWER_STATUS } from './http'
import { openAIStreamReader, pipeSSE } from './sse'
import { ProviderError, type ProviderAdapter } from './types'

export interface OpenAICompatibleConfig {
  id: string
  baseUrl: string
  /** Name of the output limit field this provider accepts. */
  maxTokensField: 'max_tokens' | 'max_completion_tokens'
  /** Send `stream_options.include_usage` on streamed calls. Needed where usage is not sent by default. */
  streamUsageOption: boolean
  /** Reads a cost in USD from the usage object. Leave out when the provider reports none. */
  reportedCost?: (usage: Record<string, unknown>) => number | null
}

/** Adapter for any provider that accepts the OpenAI chat completions format. */
export function openAICompatible(cfg: OpenAICompatibleConfig): ProviderAdapter {
  return {
    id: cfg.id,
    async call(req, apiKey, fetchFn) {
      const body: Record<string, unknown> = { ...req.passthrough, model: req.model, messages: req.messages, stream: req.stream }
      if (req.maxOutputTokens !== null) body[cfg.maxTokensField] = req.maxOutputTokens
      if (req.temperature !== null) body.temperature = req.temperature
      if (req.stream && cfg.streamUsageOption) body.stream_options = { include_usage: true }

      const { res, stop } = await timedFetch(fetchFn, `${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }, req.stream ? req.timeouts.firstByteMs : req.timeouts.totalMs)
      try {
        if (!res.ok) throw new ProviderError(res.status, (await readBody(res)).slice(0, ERROR_DETAIL_MAX))
        if (req.stream) {
          if (!res.body) throw new ProviderError(0, 'provider sent no stream body')
          const reader = openAIStreamReader(cfg.reportedCost)
          const { stream, done } = pipeSSE(res.body, { idleTimeoutMs: req.timeouts.idleMs, onLine: reader.onLine, usage: reader.usage })
          return { kind: 'stream', body: stream, done }
        }
        const raw = await readBody(res)
        let parsed: unknown
        try { parsed = JSON.parse(raw) } catch { throw new ProviderError(UNUSABLE_ANSWER_STATUS, 'invalid JSON in provider answer', true) }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new ProviderError(UNUSABLE_ANSWER_STATUS, 'invalid JSON in provider answer', true)
        const json = parsed as Record<string, unknown>
        const err = json.error
        if (typeof err === 'object' && err !== null) {
          const { code, message } = err as { code?: unknown; message?: unknown }
          const status = typeof code === 'number' && code >= 400 && code <= 599 ? code : UNUSABLE_ANSWER_STATUS
          throw new ProviderError(status, (typeof message === 'string' ? message : 'provider returned an error object').slice(0, ERROR_DETAIL_MAX))
        }
        if (typeof err === 'string' && err !== '') throw new ProviderError(UNUSABLE_ANSWER_STATUS, err.slice(0, ERROR_DETAIL_MAX))
        if (!Array.isArray(json.choices) || json.choices.length === 0) throw new ProviderError(UNUSABLE_ANSWER_STATUS, 'provider answer has no choices', true)
        const choice = (json.choices as { message?: { content?: unknown }; finish_reason?: string }[])[0]
        return {
          kind: 'json', json,
          text: typeof choice?.message?.content === 'string' ? choice.message.content : '',
          finishReason: choice?.finish_reason ?? null,
          usage: readUsage(json.usage, cfg.reportedCost),
        }
      } finally {
        stop()
      }
    },
  }
}
