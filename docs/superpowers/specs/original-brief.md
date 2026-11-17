# Build: AI Gateway for any business

You are building an open, self-hosted product that a consultant installs for client businesses. It gives each business one place to pick AI models, hold AI provider keys, log every AI call, and send alerts on spend.

Build the whole product in this run: code, database schema, tests, deploy files, and docs. Section 9 lists the files to deliver. Section 10 says when you are done.

## 1. Core idea: one gateway

Every AI call in the business goes through the **gateway**. The gateway is one HTTP service. Apps and agents call the gateway. The gateway calls the AI provider with the real key. The gateway logs the call.

This one rule gives you every feature:

- **Router**: the gateway picks the model.
- **Vault**: only the gateway reads real provider keys.
- **Monitoring**: the gateway sees every call, so it logs every call.
- **Alerts**: the gateway knows spend as it happens.

Terms used in this document. Each one means exactly this everywhere:

| Term | Meaning |
|---|---|
| **gateway** | The HTTP service that sits between callers and AI providers. |
| **provider** | An outside AI service: OpenRouter, ZenMux, Google AI Studio, Anthropic, OpenAI, and more added later. |
| **provider key** | A real API key from a provider. Lives encrypted in the vault. |
| **gateway token** | A key the gateway issues to a caller. Prefix `gw_`. It is the only key a caller ever holds. |
| **envelope** | The required request format (section 3). |
| **tier** | A named model choice: `free`, `fast-cheap`, `fast-smart`, `smartest`, `cheapest`. |
| **namespace** | A dotted name for the part of the app that made the call, like `billing.invoice-summary`. |
| **actor** | Who made the call: a human, or an agent with its owning human. |
| **catalog** | The gateway's list of every model, its provider, its prices, and its scores. |

## 2. Users and their jobs

- **Admin** (the business's tech lead, or the consultant): adds provider keys, registers namespaces, issues gateway tokens, sets budgets and alert rules, approves new models.
- **Engineer**: gets a gateway token, points their SDK at the gateway, ships features. Never sees a provider key.
- **Agent**: an automated process (CI job, AI agent, cron script). Holds a gateway token that names its owning human.
- **Finance or manager**: reads the dashboard, receives alert emails.

## 3. The envelope (required request format)

### 3.1 Native endpoint: `POST /v1/run`

```json
{
  "envelope_version": "1",
  "namespace": "billing.invoice-summary",
  "tier": "fast-cheap",
  "model": null,
  "request_id": "client-generated-uuid",
  "purpose": "Summarize one invoice for the customer email",
  "input": {
    "messages": [{ "role": "user", "content": "..." }],
    "max_output_tokens": 800
  },
  "metadata": { "customer_id": "c_123" }
}
```

Rules:

- `envelope_version`, `namespace`, `request_id`, `input.messages` are required.
- Exactly one of `tier` or `model` is set. `model` pins a catalog model ID and must be allowed for the token.
- `namespace` matches `^[a-z0-9-]+(\.[a-z0-9-]+){0,4}$` and must be registered by an admin. Unregistered namespaces are rejected. This keeps namespace names stable across apps and providers.
- `metadata` is free-form, max 2 KB, stored with the log row.
- The actor comes from the gateway token, never from the body. Section 5 covers this.

### 3.2 OpenAI-compatible endpoint: `POST /v1/chat/completions`

Most SDKs and agent tools speak the OpenAI format and accept a custom base URL. Support it so adoption is one line of config. The envelope fields move into headers:

- `X-GW-Namespace` (required)
- `X-GW-Tier` (required unless the `model` field names a catalog model)
- `X-GW-Request-Id` (required)
- `X-GW-Purpose` (optional)

Streaming (`stream: true`) works on both endpoints. Log the call once the stream ends, with final token counts.

### 3.3 Rejections

Reject any request that breaks the envelope before any provider call. Return JSON with a stable machine code and a fix hint:

```json
{ "error": { "code": "namespace_not_registered", "message": "...", "fix": "Ask an admin to register 'billing.x' at /admin/namespaces" } }
```

Codes to support at minimum: `envelope_invalid`, `namespace_missing`, `namespace_not_registered`, `tier_and_model_both_set`, `tier_unknown`, `model_not_allowed`, `token_invalid`, `token_expired`, `token_scope_denied`, `budget_exceeded`, `request_id_reused`, `no_model_available`. Log every rejection too, with the actor and code.

## 4. Router and catalog

### 4.1 Catalog sync

A scheduled job (default: every 6 hours, admin can run it by hand) pulls model lists and prices from each provider that has a key in the vault. Use each provider's official models endpoint. Check the current docs for each one; do not guess field names. OpenRouter's models endpoint includes prices and is the richest source.

Each catalog row holds: catalog ID, provider, provider model ID, context window, input price, output price, cached-input price if any, modalities, `is_free`, first-seen date, status.

New models enter with status `pending`. An admin approves them, or the admin turns on auto-approve per provider. Models a provider removes get status `retired`. Routing uses `active` models only.

### 4.2 Scores

Each model has two numbers from 0 to 100: `quality` and `speed`. Sources, in order:

1. Admin override in the dashboard. Always wins.
2. A public leaderboard or benchmark feed, if one has a stable, documented API. Check what exists. Put each source behind an adapter so it can be swapped.
3. A default from the model's price band, marked `estimated` in the UI.

Show the source of every score next to it.

### 4.3 Tier rules

| Tier | Rule |
|---|---|
| `free` | `is_free` models only. Highest quality first. Reject with `no_model_available` if none. |
| `cheapest` | Lowest blended price (input + output at a 3:1 token ratio). Free models count. |
| `fast-cheap` | speed ≥ 70, then lowest blended price. |
| `fast-smart` | speed ≥ 60 and quality ≥ 75, then highest quality. |
| `smartest` | Highest quality. Price ignored. |

Admins can edit thresholds and pin a model per tier, per namespace. Each tier keeps an ordered fallback list. If the first model returns a 5xx, 429, or timeout, try the next one, up to 2 fallbacks. Log every attempt.

### 4.4 Discovery

`GET /v1/models` returns the active catalog, filtered to models the caller's token may use. `GET /v1/tiers` returns each tier and the model it routes to right now. Both work for agents, so an agent can ask "what can I use?" before calling.

## 5. Vault and identity

### 5.1 Provider keys

- Encrypt provider keys at rest with envelope encryption: a per-key data key, wrapped by a master key. The master key comes from the host's secret store (AWS KMS, GCP KMS, Cloudflare secret, or a single `GW_MASTER_KEY` env var as the simple option).
- The admin UI shows a provider key once, at entry, then only its last 4 characters. No API returns a provider key.
- Support many keys per provider, with labels, and rotation: add the new key, mark the old one `draining`, retire it after a set time.

### 5.2 Gateway tokens

Each token belongs to exactly one actor:

- **Human token**: tied to a person (name, email).
- **Agent token**: has an agent name and a required `owner` (a human). The owner gets alerts for that agent.

Each token has scopes: allowed namespaces (wildcards like `billing.*`), allowed tiers, allowed models, optional daily and monthly spend caps, and an expiry. Store only a hash of the token. Show the full token once, at creation.

Engineers run a CLI command to get a short-lived token for local work: `gw login`, then `gw token --namespace billing.* --ttl 8h`. Sign-in uses the business's existing login (OIDC: Google Workspace, Microsoft Entra, Okta) with a magic-link email fallback.

### 5.3 The honest limit

An engineer with a gateway token can spend money, but cannot read or leak a provider key. Write this limit in the docs: a gateway token is spend power, so caps and alerts are the real guard. If a tool cannot use a custom base URL, it cannot use the gateway. Document that case and do not hand out raw keys to solve it.

## 6. Monitoring

### 6.1 One log row per call

| Field | Notes |
|---|---|
| time, latency_ms, status | |
| request_id | From the envelope. Unique per token for 24 h. |
| namespace, tier, purpose | |
| actor_type, actor_id, owner_id | `owner_id` set for agents. |
| token_id | Never the token itself. |
| provider, provider_key_label, model | The model that actually answered. |
| attempts | Fallback chain, with each error. |
| input_tokens, output_tokens, cached_tokens | |
| cost_usd | See 6.2. |
| cost_source | `provider_reported` or `computed`. |
| error_code | For rejections and failures. |
| metadata | From the envelope. |

Prompt and response text are off by default. An admin can turn on text logging per namespace, with a retention period. Default retention for log rows: 400 days.

### 6.2 Cost

Use the provider's reported cost when the response includes it (OpenRouter does). Otherwise compute it from tokens times catalog price at call time. Store which one you used.

### 6.3 Dashboard

A web UI with these views. Every view filters by date range, namespace (with prefix roll-up, so `billing` sums `billing.*`), actor, owner, provider, model, and tier:

- Spend over time, stacked by namespace.
- Top namespaces, actors, and models by spend and by call count.
- Agent spend grouped by owner.
- Error and fallback rates by provider.
- A searchable log table with a detail panel per call.
- CSV export of the log table.

## 7. Alerts

### 7.1 Threshold rules

An admin creates rules: scope (whole business, namespace prefix, actor, owner, provider, or model), metric (spend or call count), window (hour, day, month), threshold, and email recipients. Example: "Email finance@ and the owner when any agent passes $50 in a day."

### 7.2 Unusual usage

For each namespace and each actor, compare the last hour's spend to the same hour of the week over the last 4 weeks. Alert when spend is above the mean plus 3 standard deviations and above a $5 floor. The floor stops alerts on tiny numbers. Skip this check until 7 days of history exist. Admins can edit the multiplier and floor.

### 7.3 Budget caps

A cap is a threshold rule that also blocks. When a cap is hit, the gateway rejects new calls in that scope with `budget_exceeded` until the window resets or an admin raises the cap.

### 7.4 Email delivery

Send email through an adapter with these built in: SMTP, Amazon SES, Resend, Postmark. Each alert email states the rule, the number, the scope, the top 5 namespaces and actors behind it, and a link to the matching dashboard view. Send at most one email per rule per hour, and a recovery email when it clears.

## 8. Easy setup on any host

The business's host can be AWS, GCP, Azure, Cloudflare, Railway, Vercel, Fly, or a plain VM. Build for that:

- **Code**: TypeScript. HTTP layer on a web-standard framework (Hono) so the same code runs on Node, Bun, Cloudflare Workers, and Vercel functions.
- **Storage**: a storage interface with two built-in drivers: Postgres (any host) and SQLite / Cloudflare D1 (small teams). Write migrations for both.
- **Scheduled jobs**: catalog sync and alert checks run from one `runJobs()` function. Wire it to each host's scheduler (cron in Docker, Cloudflare Cron Triggers, Vercel Cron, Cloud Scheduler, EventBridge).
- **Deploy files**: a Dockerfile and `docker-compose.yml` (gateway + Postgres), `wrangler.jsonc` for Cloudflare, `vercel.json`, a Railway template, and a one-page guide per host.
- **First-run setup**: a web wizard on first visit. It creates the admin, takes the first provider key, registers a first namespace, issues a first token, and prints a working `curl` and a working SDK snippet. Target: a new business makes its first logged call within 15 minutes of deploy.
- **Config**: environment variables only for secrets and per-host values (database URL, master key, email credentials, public URL). Every other setting lives in the database and the admin UI.

Client SDK helpers: a small TypeScript package and a small Python package. Each wraps the native envelope and sets the OpenAI-compatible headers for existing SDKs.

## 9. Deliverables

1. Source code for the gateway, dashboard, CLI, and both SDK helpers, in one monorepo.
2. Database migrations for Postgres and SQLite/D1.
3. Tests: envelope validation (each rejection code), tier routing, fallback, cost math, token scopes, budget caps, the unusual-usage check, and alert email cooldown. Use recorded provider responses; no live keys in tests.
4. Deploy files and guides from section 8.
5. `README.md`: what it is, 15-minute quick start, architecture diagram, the honest limit from 5.3.
6. `docs/envelope.md`: the full request format, every error code, and examples in curl, TypeScript, and Python.
7. `docs/adding-a-provider.md`: how to add a provider adapter.
8. `DECISIONS.md`: each choice you made that this document left open, with the reason.

## 10. Done when

- Every requirement in sections 3 to 8 is built or listed in `DECISIONS.md` with a reason it was cut.
- All tests pass.
- `docker compose up` starts the gateway. The setup wizard runs. A `curl` with a valid envelope returns a model answer and creates one log row with namespace, actor, model, and cost.
- A `curl` missing `namespace` returns `namespace_missing` and creates a rejection log row.
- An agent token call shows its owner in the log row and in the dashboard.
- A test run of a threshold rule sends one email through a local SMTP catcher (Mailpit), and a second breach inside the hour sends none.
