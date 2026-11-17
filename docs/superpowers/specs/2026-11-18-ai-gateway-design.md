# AI Gateway: design

Date: 2026-11-18. Status: waiting for review.

## 1. What this is

A self-hosted HTTP service that sits between a business's apps and its AI providers. Apps call the gateway with a gateway token. The gateway picks the model, calls the provider with the real key, logs the call, and sends spend alerts.

The base requirements are the brief in [original-brief.md](original-brief.md), sections 1 to 10. This design does not repeat them. It records the choices the brief left open and the four additions asked for on 2026-11-17:

1. Reuse existing tools where they are safe and fit.
2. A rule block: admin rules that limit how models are used and block some prompts.
3. Screens that are clean and easy to read.
4. A public repo under the `titusdecali` GitHub account, with full docs and an agent setup prompt.

Out of scope for this build: connecting the gateway to Proxylang, Tappy, or any other existing project. That happens in a separate chat. This build reads and changes no existing project and uses no production key.

## 2. Repo layout

One pnpm workspace at `/Users/lotus/Documents/github/ai-gateway`, repo `titusdecali/ai-gateway`. Private during the build. Titus makes it public.

```
packages/
  gateway/      Hono app: endpoints, router, vault, logs, alerts, rules, jobs
  dashboard/    Vue 3 + Vite single-page app, built to static files
  cli/          the `gw` command
  sdk-ts/       TypeScript helper
  sdk-py/       Python helper
deploy/         Dockerfile, docker-compose.yml, wrangler.jsonc, vercel.json, railway.json
docs/           envelope.md, adding-a-provider.md, rules.md, one guide per host
README.md  DECISIONS.md  SETUP_PROMPT.md  LICENSE (MIT)
```

The gateway serves the built dashboard files itself, so a deploy is one service.

## 3. Existing tools used

| Job | Tool | Why this one |
|---|---|---|
| HTTP server | Hono | The brief names it. Runs on Node, Bun, Cloudflare Workers, Vercel. |
| Database access | Kysely | One typed query layer with drivers for Postgres, SQLite, and D1. Drizzle was rejected: it needs a separate table definition per database. |
| Request validation | Zod | Envelope checks with exact error paths. |
| OIDC sign-in | Arctic | Small, web-standard, covers Google, Microsoft Entra, Okta. |
| SMTP | Nodemailer | Node and Bun only. See section 9 for Workers. |
| AWS request signing (SES, KMS) | aws4fetch | Web-standard, so it runs on Workers. |
| Tests | Vitest | Runs the same tests against SQLite and Postgres. |
| Charts | Unovis or Chart.js | Picked in the dashboard step after a look at both. |
| Local agent usage | ccusage | Section 8. |

Written here, not reused:

- Provider adapters. OpenRouter, ZenMux, OpenAI, and Google AI Studio accept the OpenAI chat format, so one adapter with per-provider settings covers them. Anthropic gets its own adapter.
- LiteLLM was rejected: it is Python and cannot run on Cloudflare Workers. Portkey's gateway was rejected: it has its own config and routing format, which would sit on top of the envelope and tiers the brief defines.

## 4. Data and request flow

One call, in order. A failure at any step returns the error JSON from brief section 3.3 and writes a rejection log row.

1. Read the gateway token. Look up its hash. Check expiry.
2. Parse the envelope (native body, or OpenAI body plus `X-GW-*` headers). Both endpoints produce the same internal request object.
3. Check the namespace is registered and inside the token's scopes.
4. Check `request_id` has not been used by this token in the last 24 hours.
5. Check budget caps for every scope the call falls under.
6. Pick the model: the pinned model, or the tier's current model for this namespace.
7. Run the rule block (section 5), if it is on.
8. Call the provider. On a 5xx, 429, or timeout, try the next model in the tier's fallback list, up to 2 fallbacks.
9. Return the answer. For a stream, pass chunks through and read token counts from the final chunk.
10. Write one log row with cost and every attempt.

Tables: `users`, `sessions`, `provider_keys`, `gateway_tokens`, `namespaces`, `catalog_models`, `model_scores`, `tier_settings`, `call_logs`, `call_texts`, `alert_rules`, `alert_events`, `rules`, `local_usage`, `settings`.

## 5. The rule block

Off by default. One switch in the admin screen turns it on. With it off, no rule code runs and no call is slower.

A rule has: name, on/off, scope (all calls, or a namespace prefix), kind, settings, and action. The action is `block` (reject the call) or `flag` (let it through and mark the log row).

### 5.1 Fixed rules

Checked by code. No cost, no model call. They run first.

- Allowed or denied models for a scope.
- Maximum input tokens and maximum output tokens.
- Denied pattern: an admin-written regular expression, matched against the prompt text.
- Built-in detectors: payment card numbers (with a Luhn check), and strings shaped like API keys.
- Require a non-empty `purpose`.

### 5.2 Judged rules

The admin writes a rule in plain English, for example "No legal advice." A judge model reads the prompt and answers yes or no with a confidence number.

- The admin picks the judge model from the catalog. The suggested pick is Jev (`typesafe/jev-1.13` through OpenRouter). Jev answers typed yes/no questions with a probability and, by the note of 2026-09-21, costs $0.042 per million input tokens. The build re-checks that price and the request format against current docs before coding the adapter.
- Second judge: when the first judge's confidence falls in an unsure band (default 0.35 to 0.65), the gateway asks a second model (suggested: Claude Haiku 5.5 with thinking off). The admin can turn this off.
- All judged rules for one call go in one judge request, so a call pays for one check, not one per rule.
- If the judge fails or times out (default 2 seconds), the admin setting decides: let the call through and flag it (default), or block it.
- A prompt longer than the judge's context window is cut to the last messages that fit. The log row records that it was cut.
- Judge calls get their own log rows under the reserved namespace `gateway.rules`, with cost, so rule spend shows on the dashboard.

Two judge adapters sit behind one interface: one for Jev's typed-question format, one for any chat model (it asks for JSON back).

### 5.3 What the caller sees

A new error code, `rule_blocked`:

```json
{ "error": { "code": "rule_blocked", "message": "Blocked by rule 'No legal advice'", "fix": "Change the request, or ask an admin about this rule at /admin/rules" } }
```

The log row stores the rule id, the kind, and the judge's confidence.

### 5.4 Limits, stated in the docs

- Rules check the request, not the model's answer. Checking answers would need the gateway to hold back a stream until it ends.
- A judge model is sometimes wrong. The `flag` action lets an admin watch a rule for a week before switching it to `block`.
- Jev's accuracy outside English is not published. The docs say to test a rule in `flag` mode on real traffic in each language first.

## 6. Screens

Vue 3 single-page app. Built with the `design-taste-frontend` and `ui-ux-pro-max` skills, and checked in a real browser at desktop and phone widths.

Seven pages and one wizard:

| Page | Holds |
|---|---|
| Overview | Spend over time by namespace, top namespaces / actors / models, agent spend by owner, error and fallback rates. |
| Logs | Searchable table, detail panel per call, CSV export. |
| Models | Catalog, approve pending models, scores with their source, tier settings and pins. |
| Access | Provider keys, gateway tokens, namespaces. |
| Alerts | Threshold rules, budget caps, unusual-usage settings, alert history. |
| Rules | The rule block: master switch, rule list, judge settings, a test box that runs a sample prompt against the rules. |
| Settings | Email provider, sign-in providers, retention, text logging per namespace. |
| Setup wizard | First visit only: admin, first provider key, first namespace, first token, working `curl` and SDK snippet. |

Rules for every page:

- One filter bar, the same on every page: date range, namespace, actor, owner, provider, model, tier. The filter lives in the URL, so a view can be linked from an alert email.
- One main action per page. Forms open in a side panel, not a new page.
- Empty states say what to do next.
- Light and dark themes. No decoration that carries no information.

Roles: `admin` (everything), `engineer` (own tokens, logs, models), `viewer` (dashboard and logs, read-only; for finance).

## 7. Sign-in and the CLI

- Dashboard sign-in: OIDC through Arctic, with magic-link email as the fallback. Sessions are cookies.
- `gw login` opens the browser, signs in, and stores a session on the engineer's machine. `gw token --namespace billing.* --ttl 8h` asks the gateway for a short-lived token inside the scopes that engineer is allowed.
- Other commands: `gw models`, `gw tiers`, `gw usage import`.

## 8. ccusage: local agent usage

Claude Code and Codex on a subscription plan do not call the gateway, so the gateway cannot log them. `gw usage import` runs ccusage on the engineer's machine, reads its JSON daily totals, and posts them to `POST /v1/usage/local` with the engineer's token.

- Stored in `local_usage`: date, actor, tool, model, tokens, cost, and the source `ccusage`.
- Shown in its own "Local agent use" section on the Overview page, labelled as reported by the machine, not measured by the gateway.
- Never added to gateway spend totals, budget caps, or alerts. Those use measured calls only.
- The build checks ccusage's current command and JSON fields before coding this.

## 9. Host differences

- **Master key**: an interface with three drivers. `env` reads `GW_MASTER_KEY` (covers Cloudflare secrets, Railway, Vercel, Docker). `aws-kms` and `gcp-kms` call those services over HTTP.
- **Email on Cloudflare Workers**: Workers cannot open the socket Nodemailer needs. On Workers, use SES, Resend, or Postmark. The Cloudflare guide says so.
- **Storage**: Postgres through `postgres.js`. SQLite through `better-sqlite3` on Node and Bun, and D1 on Workers. Migrations are written once as SQL statements with three column types (`INTEGER`, `TEXT`, `REAL`). The Postgres form maps `INTEGER` to `BIGINT` and `REAL` to `DOUBLE PRECISION`. Times are stored as milliseconds, JSON as text, and true/false as 0/1, so both databases behave the same.
- **Jobs**: `runJobs()` runs catalog sync, alert checks, key retirement, and log retention. Docker runs it from a timer inside the Node process. Workers and Vercel use their cron settings.

## 10. Tests

- Unit tests for every item in brief section 9.3, plus: each fixed rule, the judge flow (pass, block, unsure band to second judge, judge failure in both modes), and the ccusage import.
- Provider responses are recorded fixtures. No test uses a live key.
- The storage tests run against SQLite always, and against Postgres when `TEST_DATABASE_URL` is set. `docker compose` provides it.
- End checks from brief section 10, run by hand against `docker compose up` with Mailpit, using a fake provider server so no real key is needed. One last check with a real OpenRouter key happens only if Titus supplies a test key for it.

## 11. Build order

Each step ends with passing tests and a commit.

1. Workspace, database tables, envelope, tokens, one provider adapter, log rows.
2. Catalog sync, scores, tiers, fallback, discovery endpoints.
3. Budget caps, threshold alerts, unusual-usage check, email adapters.
4. Rule block.
5. Dashboard and setup wizard.
6. CLI, both SDK helpers, ccusage import.
7. Deploy files, host guides, README, docs, `SETUP_PROMPT.md`, `DECISIONS.md`.

## 12. Agent setup prompt

`SETUP_PROMPT.md` is a prompt a person pastes into a coding agent. It tells the agent to ask which host to use, deploy with that host's guide, create the master key, open the wizard, and confirm one logged call. It tells the agent to ask the person to type each provider key into the wizard themselves, so the key never passes through the agent.

## 13. Open items settled during the build

Each lands in `DECISIONS.md` with its reason:

- Which public source feeds quality and speed scores. Artificial Analysis is the first to check. If no source has a stable documented API, scores come from price bands and admin overrides only.
- The chart library.
- Any brief requirement that is cut.
