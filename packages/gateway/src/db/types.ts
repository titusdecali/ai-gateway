import type { Kysely } from 'kysely'

export type Role = 'admin' | 'engineer' | 'viewer'
export type ActorType = 'human' | 'agent'
export type ModelStatus = 'pending' | 'active' | 'retired'
export type KeyStatus = 'active' | 'draining' | 'retired'
export type CallStatus = 'ok' | 'rejected' | 'failed' | 'aborted'

export interface UserRow { id: string; email: string; name: string; role: Role; created_at: number }

export interface ProviderKeyRow {
  id: string; provider: string; label: string
  ciphertext: string; wrapped_key: string; last4: string
  status: KeyStatus; drain_until: number | null; created_at: number
}

export interface NamespaceRow { name: string; created_at: number; log_text: number; text_retention_days: number | null }

export interface TokenRow {
  id: string; token_hash: string; label: string
  actor_type: ActorType
  actor_id: string            // user id for a human, agent name for an agent
  owner_id: string | null     // user id of the owning human; set for agents
  allowed_namespaces: string  // JSON array of patterns, e.g. ["billing.*"]
  allowed_tiers: string | null   // JSON array, null = every tier
  allowed_models: string | null  // JSON array of catalog ids, null = every model
  daily_cap_usd: number | null; monthly_cap_usd: number | null
  expires_at: number | null; revoked_at: number | null; created_at: number
}

export type ScoreSource = 'admin' | 'feed' | 'estimated'
export type PriceSource = 'provider' | 'openrouter' | 'admin' | 'none'

export interface CatalogModelRow {
  id: string                  // "<provider>/<provider_model_id>"
  provider: string; provider_model_id: string
  context_window: number | null
  input_price: number; output_price: number; cached_input_price: number | null
  modalities: string          // JSON array
  is_free: number; first_seen: number; status: ModelStatus
  quality: number; speed: number
  quality_source: ScoreSource; speed_source: ScoreSource
  price_source: PriceSource
}

export interface RequestIdRow { token_id: string; request_id: string; time: number }

export interface CallLogRow {
  id: string; time: number; latency_ms: number; status: CallStatus
  request_id: string | null; namespace: string | null; tier: string | null; purpose: string | null
  actor_type: ActorType | null; actor_id: string | null; owner_id: string | null; token_id: string | null
  provider: string | null; provider_key_label: string | null; model: string | null
  attempts: string            // JSON array of { model, provider, status, error? }
  attempt_count: number
  input_tokens: number; output_tokens: number; cached_tokens: number
  cost_usd: number; cost_source: 'provider_reported' | 'computed' | null
  error_code: string | null; metadata: string | null
}

export interface TierSettingRow {
  namespace: string           // a namespace name, or '*' for every namespace
  tier: string
  pinned_model: string | null
  fallback_models: string | null   // JSON array of catalog ids, in order
  updated_at: number
}
export interface SettingRow { key: string; value: string; updated_at: number }

export interface DB {
  users: UserRow
  provider_keys: ProviderKeyRow
  namespaces: NamespaceRow
  gateway_tokens: TokenRow
  catalog_models: CatalogModelRow
  request_ids: RequestIdRow
  call_logs: CallLogRow
  tier_settings: TierSettingRow
  settings: SettingRow
}

export type Db = Kysely<DB>
export type Dialect = 'sqlite' | 'postgres'
