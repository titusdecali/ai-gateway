// Small helper for the AI gateway. No dependencies.
// Uses only fetch, crypto.randomUUID, TextDecoder, and streams, so it runs on
// Node 22, Bun, Deno, and Cloudflare Workers.

/** The tier names the gateway accepts. */
export const TIERS = ['free', 'cheapest', 'fast-cheap', 'fast-smart', 'smartest'] as const
export type Tier = (typeof TIERS)[number]

export interface Message { role: string; content: unknown }

export interface GatewayOptions {
  /** Gateway address, for example `https://gateway.example.com`. */
  baseUrl: string
  /** A gateway token (`gw_...`), or a function that returns one. The function is called for every request. */
  token: string | (() => string | Promise<string>)
  /** Use this instead of the global `fetch`. Tests pass a fake here. */
  fetch?: typeof fetch
}

export interface RunInput {
  namespace: string
  /** Set exactly one of `tier` and `model`. */
  tier?: Tier
  model?: string
  messages: Message[]
  purpose?: string
  maxOutputTokens?: number
  temperature?: number
  metadata?: Record<string, unknown>
  /** A new UUID is made for each call when this is not set. */
  requestId?: string
}

export interface RunUsage {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  costUsd: number | null
  costSource: string
}

export interface RunResult {
  text: string
  finishReason: string | null
  model: string
  provider: string
  usage: RunUsage
  requestId: string
}

/** Token counts read from the last chunk of a stream. The gateway's cost is not in the stream. */
export interface StreamUsage { inputTokens: number; outputTokens: number; cachedTokens: number }

export interface OpenAIOptions {
  baseURL: string
  apiKey: string
  defaultHeaders: Record<string, string>
  fetch: typeof fetch
}

/** Any error the gateway answers with, or that arrives inside a stream. */
export class GatewayError extends Error {
  constructor(readonly code: string, message: string, readonly fix: string, readonly status: number, readonly requestId?: string) {
    super(message)
    this.name = 'GatewayError'
  }
}

function errorFrom(body: unknown, status: number): GatewayError {
  const e = (body as { error?: Record<string, unknown> } | null)?.error
  if (e && typeof e.code === 'string' && typeof e.message === 'string') {
    return new GatewayError(e.code, e.message, typeof e.fix === 'string' ? e.fix : '', status)
  }
  // The body is not the gateway's error shape (for example a proxy page). Its text is not shown.
  return new GatewayError('http_error', `The gateway answered with HTTP ${status}.`, 'Check the base URL and that the gateway is running.', status)
}

async function readJson(res: Response): Promise<unknown> {
  try { return await res.json() } catch { return null }
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** The text pieces of an answer, read from a stream. Read it with `for await`. `usage` is set when the stream ends. */
export class GatewayStream implements AsyncIterable<string> {
  /** Token counts. `null` until the stream has ended, and stays `null` if the provider sent none. */
  usage: StreamUsage | null = null
  /** The model the gateway chose, from the `x-gw-model` header. */
  model: string | null = null
  private used = false

  /** `open` runs on the first read, so the request starts only when the caller reads. */
  constructor(private readonly open: () => Promise<Response>, private readonly requestId?: string) {}

  async *[Symbol.asyncIterator](): AsyncGenerator<string, void, undefined> {
    if (this.used) throw new Error('This stream was already read.')
    this.used = true
    const res = await this.open()
    this.model = res.headers.get('x-gw-model')
    if (!res.body) return
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        // Line ends can be \n, \r\n, or \r. A final partial line is handled when the stream is done.
        const lines = buffer.split(/\r\n|\n|\r/)
        buffer = done ? '' : lines.pop() ?? ''
        for (const line of lines) {
          const piece = this.handle(line)
          if (piece) yield piece
        }
        if (done) return
      }
    } finally {
      reader.cancel().catch(() => {})
    }
  }

  private handle(line: string): string {
    if (!line.startsWith('data:')) return ''
    const data = line.slice(5).trim()
    if (data === '' || data === '[DONE]') return ''
    let event: Record<string, any>
    try { event = JSON.parse(data) } catch { return '' }
    if (typeof event !== 'object' || event === null) return ''
    if (event.error) {
      // The gateway sends this when a provider fails after the stream has started.
      const err = event.error
      throw new GatewayError(
        typeof err.code === 'string' ? err.code : 'provider_error',
        typeof err.message === 'string' ? err.message : 'The provider failed during the stream.',
        'Send a new request_id to try again. A provider may have charged for this attempt.',
        502,
        this.requestId,
      )
    }
    const u = event.usage
    if (u && typeof u === 'object') {
      this.usage = {
        inputTokens: num(u.prompt_tokens ?? u.input_tokens),
        outputTokens: num(u.completion_tokens ?? u.output_tokens),
        cachedTokens: num(u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens),
      }
    }
    const content = event.choices?.[0]?.delta?.content
    return typeof content === 'string' ? content : ''
  }
}

/** Calls whose request id is remembered for retries. Only the newest are kept. */
const MAX_REMEMBERED_CALLS = 200

export function createGateway(options: GatewayOptions) {
  const base = options.baseUrl.replace(/\/+$/, '')
  const doFetch = (...a: Parameters<typeof fetch>) => (options.fetch ?? globalThis.fetch)(...a)
  const getToken = async () => (typeof options.token === 'function' ? options.token() : options.token)

  async function send(path: string, init: { method: string; body?: unknown }): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${await getToken()}` }
    if (init.body !== undefined) headers['content-type'] = 'application/json'
    const res = await doFetch(base + path, {
      method: init.method, headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
    if (!res.ok) throw errorFrom(await readJson(res), res.status)
    return res
  }

  function envelope(r: RunInput, stream: boolean) {
    const input: Record<string, unknown> = { messages: r.messages }
    if (r.maxOutputTokens !== undefined) input.max_output_tokens = r.maxOutputTokens
    if (r.temperature !== undefined) input.temperature = r.temperature
    input.stream = stream
    return {
      envelope_version: '1',
      namespace: r.namespace,
      ...(r.tier !== undefined ? { tier: r.tier } : {}),
      ...(r.model !== undefined ? { model: r.model } : {}),
      request_id: r.requestId ?? crypto.randomUUID(),
      ...(r.purpose !== undefined ? { purpose: r.purpose } : {}),
      input,
      ...(r.metadata !== undefined ? { metadata: r.metadata } : {}),
    }
  }

  return {
    /** POST /v1/run. */
    async run(r: RunInput): Promise<RunResult> {
      const reqId = r.requestId ?? crypto.randomUUID()
      try {
        const b = (await (await send('/v1/run', { method: 'POST', body: envelope({ ...r, requestId: reqId }, false) })).json()) as any
        return {
          text: b.output.text,
          finishReason: b.output.finish_reason ?? null,
          model: b.model,
          provider: b.provider,
          requestId: b.request_id,
          usage: {
            inputTokens: b.usage.input_tokens, outputTokens: b.usage.output_tokens, cachedTokens: b.usage.cached_tokens,
            costUsd: b.usage.cost_usd ?? null, costSource: b.usage.cost_source,
          },
        }
      } catch (e) {
        if (e instanceof GatewayError) throw new GatewayError(e.code, e.message, e.fix, e.status, reqId)
        throw e
      }
    },

    /**
     * POST /v1/run with `stream: true`. Read the text with `for await`.
     * A refusal before the stream starts throws from the first read.
     */
    stream(r: RunInput): GatewayStream {
      const reqId = r.requestId ?? crypto.randomUUID()
      return new GatewayStream(
        () => send('/v1/run', { method: 'POST', body: envelope({ ...r, requestId: reqId }, true) }),
        reqId,
      )
    },

    /** Settings for `new OpenAI(...)`. Each call gets a new `X-GW-Request-Id`, and the package's own retries of it keep that id. */
    openaiOptions(o: { namespace: string; tier?: Tier; purpose?: string }): OpenAIOptions {
      // The OpenAI package retries a timeout, 429, or 5xx by itself, and marks a retry with the header
      // `x-stainless-retry-count` (above 0). A retry must carry the id of the first attempt: the gateway
      // accepts an id once, so a retry after a timeout cannot run (and bill) the call twice.
      // Attempts of one call are matched by their body, which the package sends unchanged.
      const lastId = new Map<string, string>()
      const defaultHeaders: Record<string, string> = { 'X-GW-Namespace': o.namespace }
      if (o.tier !== undefined) defaultHeaders['X-GW-Tier'] = o.tier
      if (o.purpose !== undefined) defaultHeaders['X-GW-Purpose'] = o.purpose
      return {
        baseURL: `${base}/v1`,
        // With a token function, the real value is set per request below. This key is only a placeholder.
        apiKey: typeof options.token === 'string' ? options.token : 'gw_set_per_request',
        defaultHeaders,
        fetch: async (input, init) => {
          const headers = new Headers(input instanceof Request ? input.headers : undefined)
          if (init?.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v))
          const body = typeof init?.body === 'string' ? init.body : null
          const retry = Number(headers.get('x-stainless-retry-count') ?? 0) > 0
          let id = retry && body !== null ? lastId.get(body) : undefined
          if (id === undefined) {
            id = crypto.randomUUID()
            if (body !== null) {
              lastId.set(body, id)
              // Bounded: the oldest entries go first.
              if (lastId.size > MAX_REMEMBERED_CALLS) lastId.delete(lastId.keys().next().value!)
            }
          }
          headers.set('x-gw-request-id', id)
          if (typeof options.token === 'function') headers.set('authorization', `Bearer ${await getToken()}`)
          return doFetch(input, { ...init, headers })
        },
      }
    },

    /** GET /v1/models. */
    async models(): Promise<Record<string, unknown>[]> {
      return ((await (await send('/v1/models', { method: 'GET' })).json()) as any).data
    },

    /** GET /v1/tiers. */
    async tiers(namespace?: string): Promise<{ tier: string; model: string | null; fallbacks: string[] }[]> {
      const q = namespace === undefined ? '' : `?namespace=${encodeURIComponent(namespace)}`
      return ((await (await send(`/v1/tiers${q}`, { method: 'GET' })).json()) as any).tiers
    },
  }
}

export type Gateway = ReturnType<typeof createGateway>
