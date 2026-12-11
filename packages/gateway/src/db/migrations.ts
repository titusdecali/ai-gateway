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
  {
    id: '0002_routing',
    statements: [
      // Quality and speed each have their own source, because a feed can fill one and not the other.
      `ALTER TABLE catalog_models RENAME COLUMN score_source TO quality_source`,
      `ALTER TABLE catalog_models ADD COLUMN speed_source TEXT NOT NULL DEFAULT 'estimated'`,
      `UPDATE catalog_models SET speed_source = quality_source`,
      // 'none' means no price is known. Such a model is never routed.
      `ALTER TABLE catalog_models ADD COLUMN price_source TEXT NOT NULL DEFAULT 'provider'`,
      `ALTER TABLE call_logs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0`,
      `CREATE TABLE tier_settings (
        namespace TEXT NOT NULL, tier TEXT NOT NULL,
        pinned_model TEXT, fallback_models TEXT, updated_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, tier))`,
      `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
    ],
  },
  {
    id: '0003_alerts',
    statements: [
      // time_window, not window: window is a reserved word in SQL.
      `CREATE TABLE alert_rules (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
        scope_type TEXT NOT NULL, scope_value TEXT, metric TEXT NOT NULL,
        time_window TEXT NOT NULL, threshold REAL NOT NULL, recipients TEXT NOT NULL,
        notify_owner INTEGER NOT NULL, enabled INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
      `CREATE TABLE alert_state (
        state_key TEXT PRIMARY KEY, breached INTEGER NOT NULL, window_start INTEGER NOT NULL,
        last_email_at INTEGER, last_value REAL NOT NULL)`,
      `CREATE TABLE alert_events (
        id TEXT PRIMARY KEY, time INTEGER NOT NULL, state_key TEXT NOT NULL, rule_id TEXT,
        kind TEXT NOT NULL, scope TEXT NOT NULL, value REAL NOT NULL, threshold REAL NOT NULL,
        emailed INTEGER NOT NULL, email_error TEXT)`,
      `CREATE TABLE job_runs (name TEXT PRIMARY KEY, last_run INTEGER NOT NULL, locked_until INTEGER NOT NULL)`,
      `CREATE INDEX alert_events_time ON alert_events (time)`,
      `CREATE INDEX call_logs_owner_time ON call_logs (owner_id, time)`,
      `CREATE INDEX call_logs_token_time ON call_logs (token_id, time)`,
    ],
  },
  {
    id: '0004_rules',
    statements: [
      // The rule block. `settings` is JSON whose shape depends on `kind`.
      `CREATE TABLE rules (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL, position INTEGER NOT NULL,
        scope_namespace TEXT, kind TEXT NOT NULL, settings TEXT NOT NULL, action TEXT NOT NULL,
        created_at INTEGER NOT NULL)`,
      // rule_id: the rule that blocked the call. rule_hits: JSON array of every rule that matched.
      `ALTER TABLE call_logs ADD COLUMN rule_id TEXT`,
      `ALTER TABLE call_logs ADD COLUMN rule_hits TEXT`,
    ],
  },
  {
    id: '0005_admin',
    statements: [
      // A session is found by the hash of its cookie value. The value itself is never stored.
      `CREATE TABLE sessions (
        id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
      // One-time codes and their limits. purpose: 'signin' | 'setup' | 'oidc_state' | 'wrong_try'.
      `CREATE TABLE login_codes (
        code_hash TEXT PRIMARY KEY, email TEXT NOT NULL, purpose TEXT NOT NULL, data TEXT,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER)`,
      // What an engineer may put in a token they make for themselves.
      `CREATE TABLE user_grants (
        user_id TEXT PRIMARY KEY, allowed_namespaces TEXT NOT NULL, allowed_tiers TEXT,
        max_ttl_hours INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
      `ALTER TABLE users ADD COLUMN disabled_at INTEGER`,
      `CREATE INDEX sessions_expires ON sessions (expires_at)`,
      `CREATE INDEX login_codes_email ON login_codes (email, purpose, created_at)`,
    ],
  },
  {
    id: '0006_local_usage',
    statements: [
      // Usage that a machine reports for its local coding agents. The gateway does not measure it.
      // day is UTC, YYYY-MM-DD. One row per user, day, tool, and model: a new import of a day replaces it.
      `CREATE TABLE local_usage (
        user_id TEXT NOT NULL, day TEXT NOT NULL, tool TEXT NOT NULL, model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL,
        cache_write_tokens INTEGER NOT NULL, cost_usd REAL NOT NULL, source TEXT NOT NULL, reported_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, day, tool, model))`,
      `CREATE INDEX local_usage_day ON local_usage (day)`,
      // A command-line sign-in request. code_hash is the hash of the device code the CLI holds.
      // user_code is what the person compares in the browser. session_hash is the hash of the session given out.
      `CREATE TABLE cli_logins (
        code_hash TEXT PRIMARY KEY, user_code TEXT NOT NULL, user_id TEXT, session_hash TEXT,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, approved_at INTEGER, claimed_at INTEGER)`,
      `CREATE INDEX cli_logins_user_code ON cli_logins (user_code)`,
    ],
  },
  {
    id: '0007_easy_setup',
    statements: [
      // One row (id 1). created_at is the first start, which opens the window to claim the gateway without a code.
      // master_key is set only on Workers started without GW_MASTER_KEY: the gateway made its own key.
      `CREATE TABLE instance (id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, master_key TEXT)`,
      // A PBKDF2 hash. Null for people who sign in with an email code or a sign-in provider only.
      `ALTER TABLE users ADD COLUMN password_hash TEXT`,
    ],
  },
  {
    id: '0008_dashboard_settings',
    statements: [
      // Secrets an admin saves on the Settings page: the email service key and sign-in client secrets.
      // Sealed like provider keys. id names the use: "email", "sso.google", "sso.microsoft", "sso.okta".
      `CREATE TABLE site_secrets (id TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, wrapped_key TEXT NOT NULL, last4 TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
    ],
  },
]
