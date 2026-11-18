import { readUsage } from '../cost'
import { tapSSE } from './sse'
import { ProviderError, type ProviderAdapter } from './types'

// Longest provider error text kept in a log row.
const ERROR_DETAIL_MAX = 500

/** Adapter for any provider that accepts the OpenAI chat completions format. */
export function openAICompatible(cfg: { id: string; baseUrl: string }): ProviderAdapter {
  return {
    id: cfg.id,
    async call(req, apiKey, fetchFn) {
      const body: Record<string, unknown> = { ...req.passthrough, model: req.model, messages: req.messages, stream: req.stream }
      if (req.maxOutputTokens !== null) body.max_tokens = req.maxOutputTokens
      if (req.temperature !== null) body.temperature = req.temperature
      // OpenAI needs this to send usage in a stream. OpenRouter ignores it and always sends usage.
      if (req.stream) body.stream_options = { include_usage: true }

      let res: Response
      try {
        res = await fetchFn(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(req.timeoutMs),
        })
      } catch (e) {
        throw new ProviderError(0, e instanceof Error ? `${e.name}: ${e.message}` : 'network failure')
      }
      if (!res.ok) throw new ProviderError(res.status, (await res.text()).slice(0, ERROR_DETAIL_MAX))

      if (req.stream) {
        if (!res.body) throw new ProviderError(0, 'provider sent no stream body')
        const { stream, done } = tapSSE(res.body)
        return { kind: 'stream', body: stream, done }
      }
      const json = (await res.json()) as Record<string, unknown>
      const choice = (json.choices as { message?: { content?: unknown }; finish_reason?: string }[] | undefined)?.[0]
      return {
        kind: 'json', json,
        text: typeof choice?.message?.content === 'string' ? choice.message.content : '',
        finishReason: choice?.finish_reason ?? null,
        usage: readUsage(json.usage),
      }
    },
  }
}
