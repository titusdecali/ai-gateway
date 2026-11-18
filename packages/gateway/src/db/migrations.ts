// One list for both databases. Use only INTEGER, TEXT, REAL.
// forDialect() maps INTEGER and REAL for Postgres.
// Never edit a migration that has shipped. Add a new one.
export const MIGRATIONS: { id: string; statements: string[] }[] = [
  {
    id: '0001_core',
    statements: [
      `CREATE TABLE users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        role TEXT NOT NULL, created_at INTEGER NOT NULL)`,
      `CREATE TABLE provider_keys (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, label TEXT NOT NULL,
        ciphertext TEXT NOT NULL, wrapped_key TEXT NOT NULL, last4 TEXT NOT NULL,
        status TEXT NOT NULL, drain_until INTEGER, created_at INTEGER NOT NULL)`,
      `CREATE TABLE namespaces (
        name TEXT PRIMARY KEY, created_at INTEGER NOT NULL,
        log_text INTEGER NOT NULL, text_retention_days INTEGER)`,
      `CREATE TABLE gateway_tokens (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
        actor_type TEXT NOT NULL, actor_id TEXT NOT NULL, owner_id TEXT,
        allowed_namespaces TEXT NOT NULL, allowed_tiers TEXT, allowed_models TEXT,
        daily_cap_usd REAL, monthly_cap_usd REAL,
        expires_at INTEGER, revoked_at INTEGER, created_at INTEGER NOT NULL)`,
      `CREATE TABLE catalog_models (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, provider_model_id TEXT NOT NULL,
        context_window INTEGER, input_price REAL NOT NULL, output_price REAL NOT NULL,
        cached_input_price REAL, modalities TEXT NOT NULL, is_free INTEGER NOT NULL,
        first_seen INTEGER NOT NULL, status TEXT NOT NULL,
        quality REAL NOT NULL, speed REAL NOT NULL, score_source TEXT NOT NULL)`,
      `CREATE TABLE request_ids (
        token_id TEXT NOT NULL, request_id TEXT NOT NULL, time INTEGER NOT NULL,
        PRIMARY KEY (token_id, request_id))`,
      `CREATE TABLE call_logs (
        id TEXT PRIMARY KEY, time INTEGER NOT NULL, latency_ms INTEGER NOT NULL, status TEXT NOT NULL,
        request_id TEXT, namespace TEXT, tier TEXT, purpose TEXT,
        actor_type TEXT, actor_id TEXT, owner_id TEXT, token_id TEXT,
        provider TEXT, provider_key_label TEXT, model TEXT, attempts TEXT NOT NULL,
        input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cached_tokens INTEGER NOT NULL,
        cost_usd REAL NOT NULL, cost_source TEXT, error_code TEXT, metadata TEXT)`,
      `CREATE INDEX call_logs_time ON call_logs (time)`,
      `CREATE INDEX call_logs_namespace_time ON call_logs (namespace, time)`,
      `CREATE INDEX call_logs_actor_time ON call_logs (actor_id, time)`,
    ],
  },
]
