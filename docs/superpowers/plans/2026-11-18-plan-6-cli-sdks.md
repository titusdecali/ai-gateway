# AI Gateway Plan 6: CLI, SDK Helpers, Local Usage Import

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** An engineer can run `gw login` and `gw token` to get a short-lived gateway token, list models and tiers from the terminal, and report the usage of local coding agents with `gw usage import`. Two small helper packages, TypeScript and Python, wrap the native envelope and set the headers for existing OpenAI SDKs.

**Spec:** brief sections 5.2 (CLI sign-in), 8 (SDK helpers), 9; design sections 7 and 8. Research: `docs/superpowers/research/2026-11-18-ccusage.md`. Read the notes files in `docs/superpowers/plans/` first.

**How this plan is written:** each task gives files, behaviour, and test cases. The implementer writes the code, tests first.

## Global Constraints

- Work on branch `plan-6-cli-sdks`. Implementers do not commit; the coordinator commits.
- Migration `0006_local_usage` is added. Earlier migrations are never edited.
- Packages: `packages/cli` (name `@ai-gateway/cli`, binary `gw`), `packages/sdk-ts` (name `@ai-gateway/sdk`), `packages/sdk-py` (name `ai-gateway-sdk`, import `ai_gateway`). No runtime dependency in the CLI or the TypeScript helper beyond Node 22's standard library. The Python helper uses only the standard library (`urllib`), Python 3.10 or newer; `openai` is an optional extra, never imported at module load.
- The CLI stores its session in a file with mode 0600 under the user's config directory (`$XDG_CONFIG_HOME/ai-gateway/` or `~/.config/ai-gateway/`; on Windows `%APPDATA%\ai-gateway\`). It never prints a session value. It prints a gateway token only when asked (`gw token`), on standard output, with nothing else on that stream, so `export GW_TOKEN=$(gw token ...)` works. Messages go to standard error.
- No secret is written to a shell history, a log, or an error message. `--help` output shows no real value.
- Tests never call the network. The CLI takes an injected `fetch`, file system root, and browser opener. The Python tests use a local fake HTTP server from the standard library.
- Local usage is reported by a machine, not measured by the gateway. It is stored apart (`local_usage`), shown apart, and never counted in spend totals, caps, or alerts.
- Comments, help text, and docs: plain English, short sentences.

## Choices made in this plan

1. **`gw login` uses a device-style flow, not a local web server.** The CLI asks the gateway for a login request, prints a short code and a URL, and opens the browser. The person signs in to the dashboard (email code or OIDC) and approves the request there after checking the code. The CLI polls and receives its own session. Reason: it works over SSH and in containers, and needs no open port. Cost: one extra click in the browser.
2. **A CLI session is a normal admin API session** with the user's role, valid 12 hours, sent as a bearer value in the `Authorization` header instead of a cookie. The admin API accepts both. Header sessions skip the CSRF check: a browser cannot send them from another site.
3. **`gw token` calls the existing `POST /admin/api/tokens/mine`.** The token's limits come from the engineer's grant (Plan 5a). An admin sets grants in the dashboard.
4. **ccusage is run, not bundled:** `gw usage import` runs `ccusage` through the package runner it finds (`bunx`, `pnpm dlx`, `npx`, in that order) at a pinned version, reads its JSON, and posts the rows. Reason: ccusage reads each tool's local log format and changes often; pinning one version keeps the importer's parser honest. `--from-file` reads a saved JSON file instead, for machines with no package runner.
5. **ccusage's JSON shape is read tolerantly.** Its docs show more than one shape. The importer accepts the documented `daily[]` rows with `modelBreakdowns[]`, and rows missing a field are skipped with a count in the summary, never guessed. The first real run on a developer machine is a check item for Plan 7.
6. **Imports are idempotent.** A row's identity is user, date, tool, and model. Importing the same day again replaces that row.

## Database: migration 0006_local_usage

```
local_usage    user_id TEXT NOT NULL, day TEXT NOT NULL (YYYY-MM-DD), tool TEXT NOT NULL, model TEXT NOT NULL,
               input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL,
               cache_write_tokens INTEGER NOT NULL, cost_usd REAL NOT NULL, source TEXT NOT NULL, reported_at INTEGER NOT NULL,
               PRIMARY KEY (user_id, day, tool, model)
cli_logins     code_hash TEXT PK, user_code TEXT NOT NULL, user_id TEXT, session_hash TEXT,
               created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, approved_at INTEGER, claimed_at INTEGER
```

---

### Task 1: Gateway side: CLI login, header sessions, local usage

**Files:** `packages/gateway/src/db/migrations.ts`, `src/db/types.ts`, `src/admin/session.ts` (accept `Authorization: Bearer gws_...` as a session; such requests skip the CSRF guard), `src/admin/cli-login.ts`, `src/admin/local-usage.ts`, routes in `src/admin/routes-cli.ts`, `src/admin/reports.ts` (fill `localUsage` in the overview), tests.

**Routes:**
- `POST /admin/api/cli/login` (no session) → `{ deviceCode, userCode, verifyUrl, intervalSeconds, expiresInSeconds }`. `deviceCode` is a long random value held by the CLI; `userCode` is 8 characters shown to the person. Stored hashed. Valid 10 minutes. At most 20 new requests a minute across the gateway.
- `GET /admin/api/cli/login/:userCode` (signed in) → `{ userCode, createdAt, state }` so the dashboard can show what is being approved.
- `POST /admin/api/cli/login/:userCode/approve` (signed in, any role) → binds the request to the signed-in user.
- `POST /admin/api/cli/login/poll` `{ deviceCode }` (no session) → `{ state: 'pending' }`, or once after approval `{ state: 'ok', session, expiresAt, user }` where `session` starts with `gws_`. A second poll after a claim gives `{ state: 'expired' }`.
- `POST /admin/api/usage/local` (engineer and up) `{ rows: [{ day, tool, model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd }] }` (at most 2,000 rows; day `YYYY-MM-DD` not in the future and not older than 400 days; counts whole and not negative; tool and model 1 to 100 characters with no control characters) → upserts for the signed-in user, `{ stored, replaced }`.
- `GET /admin/api/usage/local` (viewer and up; filter `from`, `to`, `user`) → rows grouped by day, user, tool, model, plus totals. The overview's `localUsage` gets the top lines for its filter range.

**Tests:** the whole login flow with a fake clock; a wrong user code; approval by a disabled user's stale session refused; an expired request; a second claim; the poll never returns a session before approval; a header session works on a write without the CSRF header, and a cookie session still needs it; a `gws_` value is stored only as a hash; rate limit; usage validation for each rule; upsert replaces; one user cannot write rows for another; local usage never appears in `measure()` or in the overview totals.

### Task 2: The `gw` CLI

**Files:** `packages/cli/` (`package.json` with `bin: { gw }`, `src/main.ts`, `src/commands/{login,logout,whoami,token,models,tiers,usage}.ts`, `src/config.ts`, `src/http.ts`, `src/ccusage.ts`, tests).

**Commands:**
- `gw login --url <gateway url>`: runs the device flow; prints the code and URL on standard error; opens the browser unless `--no-browser`; stores `{ url, session, expiresAt, user }` with mode 0600.
- `gw logout`, `gw whoami`.
- `gw token --namespace <pattern>... [--tier <tier>...] [--ttl 8h] [--label <text>] [--json]`: prints the token only, or JSON with `token` and `expiresAt`.
- `gw models [--json]`, `gw tiers [--namespace <name>] [--json]`: call `/v1/models` and `/v1/tiers` with a short-lived token made for the purpose, and print an aligned table.
- `gw usage import [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--tool claude|codex|all] [--from-file <path>] [--dry-run]`: default range is the last 7 days; prints a summary (days, rows, cost, skipped rows) and, with `--dry-run`, posts nothing.
- Every command: `--help`, a non-zero exit code on failure, and the API's `message` and `fix` text on an API error. A missing or expired session says to run `gw login`.

**Tests:** argument parsing for each command; the login flow against a fake fetch (pending twice, then ok), file mode 0600, no session in output; `gw token` output is exactly the token and a newline; TTL parsing (`30m`, `8h`, `2d`, bad values); `gw usage import` parses the documented ccusage `daily --json` sample from the research file (one fixture per shape it shows), skips broken rows and counts them, splits per model, and builds the right POST; `--from-file`; `--dry-run`; the runner pick order; API errors print `message` and `fix`.

### Task 3: TypeScript helper

**Files:** `packages/sdk-ts/` (`src/index.ts`, tests, `README.md`).

**API:**
```ts
const gw = createGateway({ baseUrl, token })            // token: string | (() => string | Promise<string>)
await gw.run({ namespace, tier | model, messages, purpose?, maxOutputTokens?, temperature?, metadata?, requestId? })  // POST /v1/run; makes a request id when none is given; returns { text, model, provider, usage, requestId }
gw.stream({ ... })                                      // async iterator of text pieces, with a final usage value
gw.openaiOptions({ namespace, tier?, purpose? })        // { baseURL, apiKey, defaultHeaders } for `new OpenAI(...)`, and a `fetch` that adds a fresh X-GW-Request-Id per call
await gw.models(); await gw.tiers(namespace?)
class GatewayError extends Error { code; fix; status }
```
No dependency. Works on Node 22, Bun, Deno, and Workers (`fetch`, `crypto.randomUUID`).

**Tests:** request body and headers for `run`; a generated request id per call; `GatewayError` from the error shape; `stream` over a recorded SSE body including the safe error event; `openaiOptions` gives a new request id for each request and keeps caller headers; a token function is called per request.

### Task 4: Python helper

**Files:** `packages/sdk-py/` (`pyproject.toml`, `src/ai_gateway/__init__.py`, `tests/`, `README.md`).

**API:** `Gateway(base_url, token)` with `run(...)`, `stream(...)` (a generator), `openai_kwargs(namespace, tier=None, purpose=None)` (for `openai.OpenAI(**kwargs)`: `base_url`, `api_key`, `default_headers`, and an `http_client` hook is not required: the request id is set through `extra_headers` by a small wrapper `gw.chat(client, **kwargs)`), `models()`, `tiers(namespace=None)`, and `GatewayError(code, message, fix, status)`. Standard library only. Type hints throughout.

**Tests** (`python -m unittest`, a fake server from `http.server`): the same cases as the TypeScript helper.

### Task 5: Dashboard pieces and the end-to-end check

- Dashboard: an "Approve a CLI sign-in" screen at `/admin/cli?code=<user code>` (shows the code, asks the person to compare it with their terminal, one Approve button, the result); the "Local agent use" block on the Overview page (by person, tool, and model, labelled "Reported by each machine. Not measured by the gateway. Not counted in spend, caps, or alerts."); a "CLI" note on the Access page's Tokens tab with the three commands.
- End to end, by hand: start the gateway, `gw login` against it, approve in a browser, `gw token`, call `/v1/run` with the token, `gw models`, `gw tiers`, `gw usage import --from-file` with a sample file, and see the rows on the Overview page. Run the TypeScript and Python helpers against the running gateway and the fake provider.

## Done when

- All tests pass: gateway (SQLite and Postgres), CLI, TypeScript helper, Python helper, dashboard. Type checks are clean.
- The end-to-end check in Task 5 passes and its output is in the notes file.
