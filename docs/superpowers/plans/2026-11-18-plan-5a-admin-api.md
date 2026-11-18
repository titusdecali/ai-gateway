# AI Gateway Plan 5a: Sign-in and Admin API

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** People can sign in to the gateway, and every admin action has a JSON endpoint: provider keys, gateway tokens, namespaces, users, models and tiers, alerts and caps, rules, settings, logs, and the numbers for the dashboard. A first-run setup flow creates the first admin. Plan 5b builds the screens on top of this API.

**Architecture:** A second Hono app, `createAdminApp(deps)`, mounted at `/admin/api`. Each route checks the session and the role, validates the body with Zod, calls one of the existing admin functions (`catalog/admin.ts`, `alerts/rules.ts`, `rules/admin.ts`, `tokens.ts`) or a new query function, and returns JSON. Sessions are rows in a `sessions` table, found by the hash of a cookie value. No business logic lives in a route.

**Spec:** `docs/superpowers/specs/original-brief.md` sections 2, 5, 6.3, 8; design sections 6 and 7. Read the "Must do in Plan 5" lists in all four notes files in `docs/superpowers/plans/`: each task below names the items it owns.

**How this plan is written:** each task gives file names, routes, rules, and test cases. The implementer writes the code, tests first, one real test per listed case.

## Global Constraints

- Work on branch `plan-5a-admin-api`. Implementers do not commit; the coordinator commits.
- Migration `0005_admin` is added. Earlier migrations are never edited. Use only `INTEGER`, `TEXT`, `REAL`.
- New environment variables, all secrets or per-host values: `OIDC_GOOGLE_CLIENT_ID`, `OIDC_GOOGLE_CLIENT_SECRET`, `OIDC_MICROSOFT_TENANT`, `OIDC_MICROSOFT_CLIENT_ID`, `OIDC_MICROSOFT_CLIENT_SECRET`, `OIDC_OKTA_DOMAIN`, `OIDC_OKTA_CLIENT_ID`, `OIDC_OKTA_CLIENT_SECRET`. No others. `PUBLIC_URL` (Plan 3) is required for sign-in links and OIDC redirects.
- One new dependency: `arctic` (OIDC). The 7-day package age rule in `pnpm-workspace.yaml` stays as it is.
- Everything under `src/` runs on Node 22 and on Cloudflare Workers (the usual Node-only files aside).
- **Secrets never leave:** no endpoint returns a provider key, a gateway token after creation, a session value, a setup code, a sign-in code, an OIDC secret, or an email credential. A provider key is shown as its label and last 4 characters. A gateway token is returned once, by the endpoint that creates it.
- **Every route checks the role.** `viewer` reads the dashboard numbers and logs. `engineer` does what a viewer does, manages their own tokens, and reads models and tiers. `admin` does everything. A missing or wrong session is 401 `not_signed_in`. A role that is too low is 403 `forbidden`. Tests cover each route with no session, with a role that is too low, and with the right role.
- **Every state-changing request** (POST, PUT, PATCH, DELETE) must carry the header `x-gw-csrf: 1` and, when an `Origin` header is present, it must equal the origin of `PUBLIC_URL` (or of the request URL when `PUBLIC_URL` is not set). Otherwise 403 `csrf`.
- Error shape is the gateway's: `{ "error": { "code", "message", "fix" } }`. An `AdminInputError` becomes 400 `invalid_input` with its message. Unknown JSON fields are refused.
- Tests never call the network. Every database test goes through `makeDeps()`. Queries behave the same on SQLite and Postgres; aggregates go through `COALESCE` and `Number()`; never build `in ()` from an empty list.
- List endpoints page by `limit` (default 50, max 200) and a `cursor`. No endpoint returns an unbounded list of log rows.
- Comments and docs: plain technical English, short sentences, no metaphors.

## Choices made in this plan

1. **The first admin is created with a setup code.** While the `users` table is empty, the server prints a one-time code to its log at start and stores only its hash. `POST /admin/api/setup` needs that code. Reason: without it, whoever reaches a new gateway first becomes its admin. Cost: the installer must read the server log once.
2. **Sign-in is OIDC when configured, and a one-time code by email always.** The email code needs an email sender (Plan 3). With no sender and no OIDC, only the setup flow's first admin can sign in, with a code the server prints to its log. The docs say to set up email or OIDC first.
3. **OIDC accounts are matched by verified email.** A person must already be a user (invited by an admin) to sign in. Unknown emails are refused. Reason: a business's Google Workspace has people who should not see spend data.
4. **Sessions last 12 hours and are not extended.** The cookie is `HttpOnly`, `SameSite=Lax`, `Secure` when `PUBLIC_URL` is https, path `/admin`.
5. **An engineer's own tokens are limited by a per-user grant** set by an admin: allowed namespaces, tiers, and a maximum lifetime. `gw token` (Plan 6) uses the same endpoint.
6. **Text logging (`log_text`) is stored as a namespace setting but no prompt text is recorded yet.** The table `call_texts` and the recording are left for a later plan. The admin API exposes the setting and the docs say it has no effect yet.
7. **CSV export is capped at 100,000 rows** per request and streams.

## Database: migration 0005_admin

```
sessions      id_hash TEXT PK, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
login_codes   code_hash TEXT PK, email TEXT NOT NULL, purpose TEXT NOT NULL   -- 'signin' | 'setup' | 'oidc_state'
              data TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
user_grants   user_id TEXT PK, allowed_namespaces TEXT NOT NULL, allowed_tiers TEXT, max_ttl_hours INTEGER NOT NULL, updated_at INTEGER NOT NULL
users         ADD disabled_at INTEGER
INDEX sessions_expires ON sessions (expires_at)
```

---

### Task 1: Sessions, roles, CSRF, setup, email sign-in

**Files:** `src/db/migrations.ts`, `src/db/types.ts`, `src/admin/session.ts`, `src/admin/app.ts` (the app, the error mapping, the middleware, and the routes below), `src/admin/setup.ts`, `src/app.ts` (mount at `/admin/api`), `src/server.ts` (print the setup code), `src/errors.ts` (codes `not_signed_in` 401, `forbidden` 403, `csrf` 403, `invalid_input` 400, `not_found` already exists, `rate_limited` 429), tests `test/admin-session.test.ts`, `test/admin-setup.test.ts`.

**Routes:**
- `GET /admin/api/state` (no session needed) → `{ needsSetup, signedIn, user?: { id, email, name, role }, signIn: { email: boolean, oidc: string[] } }`.
- `POST /admin/api/setup` `{ code, email, name }` → creates the first admin and signs them in. Only while `users` is empty. Wrong code → 403. After setup → 409 `setup_done`.
- `POST /admin/api/signin/email` `{ email }` → always 200 `{ ok: true }` (never says whether the email is known). For a known, enabled user it stores a hashed 8-character code valid 10 minutes and emails it. At most 5 codes per email per hour.
- `POST /admin/api/signin/code` `{ email, code }` → session cookie. A code works once. 5 wrong tries for an email inside 10 minutes lock that email's codes.
- `POST /admin/api/signout` → deletes the session.
- `GET /admin/api/me` → the user and their grant.

**Rules:** session value = 32 random bytes, base64url; only its SHA-256 hash is stored. Codes are stored hashed. Comparison of hashes is by database lookup of the hash, never by comparing secrets in code. Expired sessions and codes are deleted by the daily retention job (`src/jobs.ts`). A disabled user's sessions stop working at once. `requireRole(minRole)` middleware. The setup code: `ensureSetupCode(deps)` creates one when `users` is empty and none is live, returns it once so `server.ts` can print `Setup code: XXXX-XXXX (open <PUBLIC_URL>/admin to finish setup)`; it is valid 24 hours and is replaced on restart.

**Tests:** state before and after setup; setup with a wrong code, a right code, twice; the session cookie flags; a request with no cookie, a bad cookie, an expired session, a disabled user; role checks (viewer on an admin route → 403); CSRF header missing → 403, wrong Origin → 403, right Origin → ok, GET needs neither; email sign-in for a known user sends one email with a code and for an unknown email sends none and still answers 200; code works once; expired code; rate limit; lockout after 5 wrong codes; signout; no response body or log line holds a session value or a code; the retention job deletes expired rows.

### Task 2: OIDC sign-in

**Files:** `src/admin/oidc.ts`, routes in `src/admin/app.ts`, `src/config.ts`, `.env.example`, `test/admin-oidc.test.ts`.

**Routes:** `GET /admin/api/signin/oidc/:provider` (provider `google`, `microsoft`, `okta`) → 302 to the provider with `state`, PKCE, and `nonce`, scopes `openid email profile`. `GET /admin/api/signin/oidc/:provider/callback?code&state` → checks state (stored hashed in `login_codes`, purpose `oidc_state`, 10 minutes, one use), exchanges the code, reads the ID token claims, requires `email_verified` true (Microsoft: the `email` claim with a tenant set), finds an enabled user with that email (case-insensitive), creates a session, and redirects to `/admin`. Any failure redirects to `/admin?signin_error=<code>` with a fixed code (`not_invited`, `email_not_verified`, `state_invalid`, `provider_error`); no provider text reaches the browser.

**Rules:** use Arctic's `Google`, `MicrosoftEntraId`, and `Okta` clients with the injected `fetch` where Arctic allows it; if Arctic does not take a custom `fetch`, wrap the token exchange behind a small interface `OidcClient { authUrl(state, verifier, nonce): URL; exchange(code, verifier): Promise<{ claims }> }` and test with a fake client. Check Arctic's current docs for constructor arguments and for how to decode ID token claims, and say what was checked. A provider is listed in `/admin/api/state` only when all its variables are set. The redirect URI is `<PUBLIC_URL>/admin/api/signin/oidc/<provider>/callback`.

**Tests:** start redirects with state stored; callback with unknown state, reused state, expired state; unverified email; unknown email; disabled user; success creates a session and redirects; a provider that is not configured → 404; config reads and validates the variables (all three of a provider or none).

### Task 3: Access endpoints (keys, tokens, namespaces, users, grants)

**Files:** `src/admin/access.ts` (query and write functions), routes in `src/admin/routes-access.ts`, `src/tokens.ts` (validation), `test/admin-access.test.ts`.

**Routes (admin unless noted):**
- Provider keys: `GET /keys` (label, provider, last4, status, drain_until, created_at), `POST /keys` `{ provider, label, secret }` (encrypts; response never holds the secret), `POST /keys/:id/drain` `{ hours }` (required, 1 to 720), `POST /keys/:id/retire`, `DELETE /keys/:id` (retired keys only).
- Namespaces: `GET /namespaces` (with call count and spend of the last 30 days), `POST /namespaces` `{ name }` (pattern, not under `gateway`), `PATCH /namespaces/:name` `{ log_text, text_retention_days }`, `DELETE /namespaces/:name` (refused when tier settings, rules, or alert rules name it; message lists what does).
- Users: `GET /users`, `POST /users` `{ email, name, role }`, `PATCH /users/:id` `{ name?, role?, disabled? }` (cannot disable or demote the last admin), `PUT /users/:id/grant` `{ allowedNamespaces, allowedTiers, maxTtlHours }`.
- Tokens: `GET /tokens` (admin: all; engineer: own; never the token), `POST /tokens` (admin: any actor; body as `NewToken` plus `expiresInHours`), `POST /tokens/mine` (engineer: a human token for themselves, scopes inside their grant, lifetime at most the grant's), `POST /tokens/:id/revoke` (admin, or the owner of the token).

**Token validation (Plan 1 notes):** expiry in the past, negative or non-finite caps, empty label, control characters in a label or agent name, a human token given an owner, an agent token without an owner or with an unknown owner, scope patterns other than `*`, `name`, or `name.*`, tiers not in `TIERS`, models not in the catalog. `authenticate` accepts `bearer` in any letter case and survives a stored scope column that is not valid JSON (treated as no access, with a `token_invalid` error).

**Tests:** each route's role checks; a created key is stored encrypted and no response or log holds the secret; key drain and retire; namespace create, duplicate, reserved, delete refused with reasons; last-admin protection; grant limits on `POST /tokens/mine` (namespace outside the grant, tier outside, lifetime too long); token returned once; revoke; each token validation message.

### Task 4: Logs and dashboard numbers

**Files:** `src/admin/reports.ts`, routes in `src/admin/routes-reports.ts`, `test/admin-reports.test.ts`.

**One filter for every endpoint here** (query string, all optional): `from`, `to` (ms; default the last 7 days; max span 400 days), `namespace` (prefix roll-up), `namespace_exact`, `actor`, `owner`, `provider`, `model`, `tier`, `status`, `flagged=1` (has rule hits), `q` (substring of request_id, purpose, or error_code; at most 100 characters). These names match the links in alert emails.

**Routes (viewer and up):**
- `GET /logs` → page of rows (newest first, cursor = time + id), each without `metadata` and `attempts`.
- `GET /logs/:id` → the full row with `attempts`, `metadata`, and `rule_hits` parsed.
- `GET /logs.csv` → streamed CSV with a header row, RFC 4180 quoting, and a leading apostrophe on any cell that starts with `=`, `+`, `-`, or `@` (spreadsheet formula injection).
- `GET /overview` → `{ totals: { spend, calls, errors, fallbacks }, series: [{ bucket, namespace, spend, calls }] (bucket = hour for spans up to 2 days, else day; top 8 namespaces by spend plus "other"), topNamespaces, topActors, topModels (each top 10 by spend with calls), agentsByOwner: [{ owner, email, spend, calls, agents }], providers: [{ provider, calls, errors, fallbacks, errorRate, fallbackRate }], ruleChecks: { spend, calls } (namespace gateway.rules), localUsage: [] }`.
- `GET /filters` → the distinct namespaces, actors, owners, providers, models seen in the last 90 days, for the filter bar (each list capped at 500).

**Rules:** an engineer and a viewer see every namespace (spend data is not secret inside the business). Bucketing is done in SQL with integer division of the time, the same on both databases. A fallback is a row with `attempt_count > 1`. An error is status `failed` or `rejected`. `gateway.rules` rows are left out of every list and total except `ruleChecks`, unless the filter names that namespace.

**Tests:** each filter alone and two together; paging with a cursor returns every row once; the span limit; overview numbers against hand-built rows, including the hour and day buckets and the "other" group; agentsByOwner; provider rates; rule-check rows kept apart; CSV quoting, the formula guard, and the row cap; `q` cannot inject SQL wildcards; role checks.

### Task 5: Models, tiers, alerts, rules, settings

**Files:** routes in `src/admin/routes-config.ts`, small additions to the existing admin function files where a read function is missing, `test/admin-config.test.ts`.

**Routes:** thin wrappers, each with its Zod body, over the existing functions:
- Models (engineer reads, admin writes): `GET /models` (all statuses, filter by status, provider, text; each with its sources and whether a cap blocks it now), `POST /models/:id/status`, `/scores`, `/price` (warn field when the price is 0 and 0), `GET /tiers?namespace=` (plan per tier with thresholds and the setting rows), `PUT /tiers/thresholds`, `PUT /tiers/setting`, `GET /sync` (last report), `POST /sync` (runs `syncCatalog` now), `PUT /sync/auto-approve`, `PUT /scores/feed` (response carries the feed's attribution text).
- Alerts (admin): `GET/POST /alert-rules`, `PATCH/DELETE /alert-rules/:id`, `GET /alert-events` (paged), `GET/PUT /unusual`.
- Rules (admin): `GET/POST /rules`, `PATCH/DELETE /rules/:id`, `POST /rules/:id/move`, `GET/PUT /rules/enabled`, `GET/PUT /rules/judge` (model choices limited to models the chat judge can use), `POST /rules/test` (calls `testRules`).
- Settings (admin): `GET /settings` (retention days, email: which sender is active and whether `EMAIL_FROM` is set, public URL, OIDC providers configured; never a secret), `PUT /settings/retention` (refuses under `MIN_RETENTION_DAYS`).

**Tests:** role checks for every route; one success and one validation failure per write route; the retention floor; the judge model list; `POST /sync` with fake sources; settings never hold a secret (assert the response text does not contain any configured secret value).

### Task 6: Serve the dashboard files

**Files:** `src/admin/static.ts`, `src/app.ts`, `src/server.ts`, `test/admin-static.test.ts`.

**Rules:** `GET /admin` and `GET /admin/*` (not under `/admin/api`) serve the built dashboard from a directory given to `createApp` as an option (`dashboardDir`, Node: `packages/dashboard/dist`). A path with a file extension serves that file or 404. Any other path serves `index.html` (the app does its own routing). Files under `assets/` get `Cache-Control: public, max-age=31536000, immutable`; `index.html` gets `no-cache`. Path traversal (`..`, encoded or not) is refused. With no dashboard directory, `/admin` answers a short plain page that says the dashboard is not built and names the command to build it. Security headers on every `/admin` response: `Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`.

**Tests:** index for `/admin` and `/admin/logs`; an asset with its cache header; a missing asset is 404; traversal attempts are refused; the headers; the not-built page.

## Done when

- All tests pass on SQLite and on Postgres; the type check is clean.
- A live run: start the server on a fresh database, read the setup code from its log, finish setup with `POST /admin/api/setup`, add a provider key, a namespace, and a token through the API, make one call with that token, and see it in `GET /admin/api/logs` and in `GET /admin/api/overview`.
