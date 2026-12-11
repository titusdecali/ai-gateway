import type { Kysely } from 'kysely'
import type { RuleAction, RuleKind } from '../rules/types'

export type Role = 'admin' | 'engineer' | 'viewer'
export type ActorType = 'human' | 'agent'
export type ModelStatus = 'pending' | 'active' | 'retired'
export type KeyStatus = 'active' | 'draining' | 'retired'
export type CallStatus = 'ok' | 'rejected' | 'failed' | 'aborted'

export interface UserRow { id: string; email: string; name: string; role: Role; created_at: number; disabled_at: number | null; password_hash: string | null }
export interface InstanceRow { id: number; created_at: number; master_key: string | null }

export interface SessionRow { id_hash: string; user_id: string; created_at: number; expires_at: number }
export interface LoginCodeRow {
  code_hash: string; email: string
  purpose: 'signin' | 'setup' | 'oidc_state' | 'wrong_try'
  data: string | null; created_at: number; expires_at: number; used_at: number | null
}
export interface LocalUsageRow {
  user_id: string; day: string; tool: string; model: string
  input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number
  cost_usd: number; source: string; reported_at: number
}
export interface CliLoginRow {
  code_hash: string; user_code: string; user_id: string | null; session_hash: string | null
  created_at: number; expires_at: number; approved_at: number | null; claimed_at: number | null
}
export interface UserGrantRow {
  user_id: string
  allowed_namespaces: string       // JSON array of patterns
  allowed_tiers: string | null     // JSON array, null = every tier
  max_ttl_hours: number; updated_at: number
}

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
  rule_id: string | null       // the rule that blocked the call
  rule_hits: string | null     // JSON array of RuleHit, null when no rule matched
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

export interface AlertRuleRow {
  id: string; name: string
  kind: 'alert' | 'cap'
  scope_type: 'all' | 'namespace' | 'actor' | 'owner' | 'provider' | 'model'
  scope_value: string | null  // null for 'all'; a value, or '*' for "each one"
  metric: 'spend' | 'calls'
  time_window: 'hour' | 'day' | 'month'  // not "window": that is a reserved word in SQL
  threshold: number
  recipients: string          // JSON array of email addresses
  notify_owner: number        // 0 or 1
  enabled: number             // 0 or 1
  created_at: number
}

export interface AlertStateRow {
  state_key: string           // '<rule id>|<scope value>' or 'unusual|<kind>|<value>'
  breached: number            // 0 or 1
  window_start: number
  last_email_at: number | null
  last_value: number
}

export interface AlertEventRow {
  id: string; time: number; state_key: string; rule_id: string | null
  kind: 'breach' | 'recovery' | 'unusual'
  scope: string; value: number; threshold: number
  emailed: number             // 0 or 1
  email_error: string | null  // HTTP status or error name only
}

export interface JobRunRow { name: string; last_run: number; locked_until: number }

export interface RuleRow {
  id: string; name: string; enabled: number; position: number
  scope_namespace: string | null   // null = every call; else a namespace prefix
  kind: RuleKind
  settings: string                 // JSON, shape depends on kind
  action: RuleAction
  created_at: number
}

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
  alert_rules: AlertRuleRow
  alert_state: AlertStateRow
  alert_events: AlertEventRow
  job_runs: JobRunRow
  rules: RuleRow
  sessions: SessionRow
  login_codes: LoginCodeRow
  user_grants: UserGrantRow
  local_usage: LocalUsageRow
  cli_logins: CliLoginRow
  instance: InstanceRow
  site_secrets: SiteSecretRow
}

export interface SiteSecretRow { id: string; ciphertext: string; wrapped_key: string; last4: string; updated_at: number }

export type Db = Kysely<DB>
export type Dialect = 'sqlite' | 'postgres'
