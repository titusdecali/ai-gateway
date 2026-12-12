// The one way the dashboard talks to the gateway.
// - Every request to the admin API sends "x-gw-csrf: 1". The gateway refuses a write without it.
// - A failed answer becomes an ApiError with the gateway's own message and fix text.
// - A 401 sends the person to the sign-in screen, unless the caller handles it.

export const API_BASE = '/admin/api'

/** The error shape every gateway endpoint answers with. */
export interface ApiErrorBody { error: { code: string; message: string; fix: string } }

export class ApiError extends Error {
  readonly code: string
  readonly fix: string
  readonly status: number
  constructor(status: number, code: string, message: string, fix: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fix = fix
  }
}

/** A list endpoint's page. */
export interface Page<T> { items: T[]; nextCursor: string | null }

type Query = Record<string, string | number | boolean | null | undefined>

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: Query
  /** Set for the calls that answer 401 as a normal result, such as a wrong sign-in code. */
  handle401?: boolean
  /** Extra headers, for a call to /v1. */
  headers?: Record<string, string>
}

let onUnauthorized: () => void = () => {}

/** The router sets this. It runs when the session has ended. */
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn
}

function withQuery(path: string, query?: Query): string {
  if (!query) return path
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') params.set(k, String(v))
  const text = params.toString()
  return text ? `${path}?${text}` : path
}

function isErrorBody(v: unknown): v is ApiErrorBody {
  if (typeof v !== 'object' || v === null || !('error' in v)) return false
  const e = (v as { error: unknown }).error
  return typeof e === 'object' && e !== null && typeof (e as { message?: unknown }).message === 'string'
}

/** Turns a failed response into an ApiError. A body that is not the gateway's error shape gets a plain message. */
export async function errorFrom(res: Response): Promise<ApiError> {
  const body: unknown = await res.json().catch(() => null)
  if (isErrorBody(body)) return new ApiError(res.status, body.error.code, body.error.message, body.error.fix ?? '')
  return new ApiError(res.status, 'http_' + res.status, `The gateway answered with HTTP ${res.status}.`, 'Try again. If it keeps failing, look at the server log.')
}

/** Sends a request to a full path (used for /v1 calls) and returns the parsed JSON. */
export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...opts.headers }
  if (path.startsWith(API_BASE)) headers['x-gw-csrf'] = '1'
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(withQuery(path, opts.query), {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(0, 'network', 'The gateway did not answer.', 'Check that the gateway is running, then try again.')
  }
  if (!res.ok) {
    const err = await errorFrom(res)
    if (res.status === 401 && !opts.handle401) onUnauthorized()
    throw err
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/** A call to the admin API. `path` starts with a slash, such as "/keys". */
export function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  return request<T>(API_BASE + path, opts)
}

// ---- Shapes the screens read.

export type Role = 'admin' | 'engineer' | 'viewer'
export interface User { id: string; email: string; name: string; role: Role }

export interface GatewayState {
  needsSetup: boolean
  setupNeedsCode: boolean
  signedIn: boolean
  user?: User
  signIn: { email: boolean; emailDelivery: boolean; password: boolean; oidc: string[] }
}

export interface ProviderKey {
  id: string; provider: string; label: string; last4: string
  status: 'active' | 'draining' | 'retired'; drain_until: number | null; created_at: number
}

export interface CatalogModel {
  id: string; provider: string; providerModelId: string; status: 'active' | 'pending' | 'retired' | string
  contextWindow: number | null; inputPrice: number; outputPrice: number; cachedInputPrice: number | null; isFree: boolean
  quality: number | null; speed: number | null; firstSeen: number; blockedByCap: boolean
  /** 'none' when no price is known; such a model cannot be allowed until an admin sets one. */
  priceSource?: 'provider' | 'openrouter' | 'admin' | 'none' | string
}

export interface SyncProviderReport { ok: boolean; added: number; updated: number; retired: number; error?: string }
export interface SyncReport { time: number; providers: Record<string, SyncProviderReport>; scoreFeed: unknown }
export interface SyncSettings { lastSync: SyncReport | null; autoApprove: Record<string, boolean>; scoreFeed: string }

export interface Namespace { name: string; created_at: number; log_text: boolean; text_retention_days: number | null; calls: number; spend_usd: number }

export interface GatewayToken {
  id: string; label: string; actor_type: 'human' | 'agent'; actor_id: string; owner_id: string | null
  allowed_namespaces: string[]; allowed_tiers: string[] | null; allowed_models: string[] | null
  daily_cap_usd: number | null; monthly_cap_usd: number | null
  expires_at: number | null; revoked_at: number | null; created_at: number
}
/** Only the answer to "create a token" holds the token value. */
export interface NewGatewayToken extends GatewayToken { token: string }

export interface CallAttempt { model: string; provider: string; status: number; error?: string; mayHaveBilled?: boolean }

export interface LogRow {
  id: string; time: number; latency_ms: number; status: string; request_id: string | null
  namespace: string | null; tier: string | null; actor_type: string | null; actor_id: string | null; owner_id: string | null
  provider: string | null; provider_key_label: string | null; model: string | null; attempt_count: number
  input_tokens: number; output_tokens: number; cached_tokens: number; cost_usd: number; error_code: string | null
}

export const TIERS = ['free', 'cheapest', 'fast-cheap', 'fast-smart', 'smartest'] as const
export type Tier = (typeof TIERS)[number]

/** The answer of POST /v1/run. */
export interface RunAnswer {
  request_id: string; model: string; provider: string
  output: { text: string; finish_reason: string | null }
  usage: { input_tokens: number; output_tokens: number; cached_tokens: number; cost_usd: number; cost_source: string | null }
}

/** A test call with a gateway token. The token is passed in and kept nowhere. */
export function runCall(token: string, body: unknown): Promise<RunAnswer> {
  return request<RunAnswer>('/v1/run', { body, headers: { authorization: `Bearer ${token}` }, handle401: true })
}

/** GET /insights: whether reports and Ask are on, and the model they use (null: the Fast and smart model choice). */
export interface InsightsSettings { enabled: boolean; model: string | null }

/** A chart the model may add to an Ask answer. The gateway validates it; ask.ts checks it again before drawing. */
export interface AskChart {
  type: 'bar' | 'line' | 'table'
  title: string
  unit: 'usd' | 'calls' | 'percent'
  labels: string[]
  series: { name: string; values: number[] }[]
}

/** One filter of an Ask plan, by kind. Callers and owners are people's names. */
export interface AskFilter { app?: string; caller?: string; owner?: string; model?: string; provider?: string }

/** What the gateway counted for an Ask answer. `fallback`: the dates could not be read, so it is the last 30 days. */
export interface AskPlan {
  groupBy: 'day' | 'app' | 'caller' | 'owner' | 'model' | 'provider' | null
  metric: 'spend' | 'calls' | 'errors'
  filter: AskFilter
  /** Filter values that match no name. They were left out of the numbers. */
  unmatched: AskFilter
  fallback: boolean
}

/** The answer of POST /insights/ask. `range` holds the days the numbers cover, both included, as YYYY-MM-DD. */
export interface AskAnswer {
  text: string; chart: AskChart | null; model: string; costUsd: number
  range: { from: string; to: string }
  /** Missing from gateways before it was added. */
  plan?: AskPlan
}

/** The answer of POST /insights/report. `range` is missing from gateways before it was added. */
export interface ReportAnswer { text: string; model: string; costUsd: number; range?: { from: string; to: string } }
