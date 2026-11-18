# AI Gateway Plan 3: Budgets, Alerts, Email, Jobs

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** The gateway blocks calls that are over a budget cap, emails people when a spend rule is passed or usage is unusual, and runs its scheduled work (catalog sync, alert checks, key retirement, log retention) from one `runJobs()` function.

**Architecture:** Spend is always read from `call_logs`. One file, `spend.ts`, owns every aggregate query. Caps are checked in `handleCall` before routing. Alert rules, their state, and their history live in three new tables. Email goes through one `EmailSender` interface with four senders. `runJobs()` decides what is due from a `job_runs` table, so it is safe to call from any scheduler as often as once a minute.

**Tech Stack:** Same as Plans 1 and 2, plus `aws4fetch` (SES request signing) and `nodemailer` (SMTP, Node only).

**Spec:** `docs/superpowers/specs/original-brief.md` sections 6.1, 7, 8, and 10; `docs/superpowers/specs/2026-11-18-ai-gateway-design.md` section 9. Read `2026-11-18-plan-1-notes.md` and `2026-11-18-plan-2-notes.md` ("Must do in Plan 3") first.

**How this plan is written:** each task gives exact file names, exported names and types, rules, and a test table. The implementer writes the code. Every row of a test table gets one real test, written before the code.

## Global Constraints

- Work on branch `plan-3-budgets-alerts`. Implementers do not commit; the coordinator commits.
- Migration `0003_alerts` is added. Earlier migrations are never edited. Use only `INTEGER`, `TEXT`, `REAL`.
- Environment variables added by this plan, all secrets or per-host values: `PUBLIC_URL`, `EMAIL_FROM`, `SMTP_URL`, `RESEND_API_KEY`, `POSTMARK_SERVER_TOKEN`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `SES_REGION`. No others. Every tuning number is a named constant with a reason comment, or a row in `settings`.
- Everything under `src/` runs on Node 22 and on Cloudflare Workers, except `src/server.ts`, `src/db/open.ts`, and `src/email/smtp.ts` (Node only, imported only by `src/server.ts`).
- Tests never call the network and never send real email. Email goes through an injected `EmailSender`. HTTP senders take an injected `fetch`.
- Every database test goes through `makeDeps()` / `makeTestDb()`. Queries behave the same on SQLite and Postgres. Every aggregate result is passed through `Number()` and `COALESCE(..., 0)` (Plan 1 notes: Postgres returns some sums as strings). Never build `in ()` from an empty list.
- No email credential, provider key, or gateway token is stored in a table, written to a log, or printed. Sender error text stored in `alert_events.email_error` is the HTTP status or error name only.
- Times are integer milliseconds. Windows are in UTC. JSON columns are text. True/false columns are 0/1.
- Comments and docs: plain technical English, short sentences, no metaphors.

## Choices made in this plan

1. **Email credentials and the sender address come from environment variables.** The sender is picked by which credential is set, in this order: `RESEND_API_KEY`, `POSTMARK_SERVER_TOKEN`, `SMTP_URL`, `SES_REGION` with AWS keys. Reason: the brief lists email credentials as environment values, and it keeps secrets out of the database. Cost: changing the email provider needs a restart.
2. **Windows are calendar windows in UTC:** the current hour, day, or month. Reason: "until the window resets" in the brief needs a fixed reset time. Cost: a business far from UTC sees the day reset at an odd local hour. A time zone setting can come later.
3. **A cap counts recorded spend only.** Calls that are running when the cap is reached are not counted, so spend can pass a cap by the cost of the calls in flight. Reason: counting in-flight calls needs a reservation system. The docs state it.
4. **Spend that the gateway cannot know is not counted:** failed attempts before a fallback, and streams that failed or that the caller left (Plan 2 notes). The docs state it.
5. **A rule with scope value `*` is checked once per value.** "Any agent over $50 a day" is scope type `actor`, value `*`: each actor is checked on its own and gets its own cooldown.
6. **Unusual usage needs 7 days of history and uses up to 4 earlier weeks.** A week with no rows in that hour counts as $0 once the history covers it.
7. **Alert checks run every 5 minutes.** Catalog sync every 6 hours. Log retention and key retirement once a day. `runJobs()` may be called more often; it skips work that is not due.
8. **Token caps (`daily_cap_usd`, `monthly_cap_usd` on a gateway token) are enforced with the same code as cap rules.**

## Database: migration 0003_alerts

```
alert_rules   id TEXT PK, name TEXT NOT NULL, kind TEXT NOT NULL            -- 'alert' | 'cap'
              scope_type TEXT NOT NULL    -- 'all' | 'namespace' | 'actor' | 'owner' | 'provider' | 'model'
              scope_value TEXT            -- null for 'all'; a value, or '*' for "each one"
              metric TEXT NOT NULL        -- 'spend' | 'calls'
              time_window TEXT NOT NULL   -- 'hour' | 'day' | 'month'
              threshold REAL NOT NULL, recipients TEXT NOT NULL            -- JSON array of email addresses
              notify_owner INTEGER NOT NULL, enabled INTEGER NOT NULL, created_at INTEGER NOT NULL
alert_state   state_key TEXT PK           -- '<rule id>|<scope value>' or 'unusual|<kind>|<value>'
              breached INTEGER NOT NULL, window_start INTEGER NOT NULL, last_email_at INTEGER, last_value REAL NOT NULL
alert_events  id TEXT PK, time INTEGER NOT NULL, state_key TEXT NOT NULL, rule_id TEXT,
              kind TEXT NOT NULL          -- 'breach' | 'recovery' | 'unusual'
              scope TEXT NOT NULL, value REAL NOT NULL, threshold REAL NOT NULL,
              emailed INTEGER NOT NULL, email_error TEXT
job_runs      name TEXT PK, last_run INTEGER NOT NULL, locked_until INTEGER NOT NULL
INDEX alert_events_time ON alert_events (time)
INDEX call_logs_owner_time ON call_logs (owner_id, time)
```

A namespace scope value is a prefix: `billing` covers `billing` and every `billing.*` name. A cap rule (`kind = 'cap'`) is also evaluated as an alert.

New `settings` keys (in `SettingValues`, with defaults): `'alerts.unusual': { enabled: true, multiplier: 3, floorUsd: 5 }`, `'logs.retention_days': 400`.

---

### Task 1: Migration, types, and spend queries

**Files:** modify `src/db/migrations.ts`, `src/db/types.ts`, `src/settings.ts`; create `src/spend.ts`, `test/spend.test.ts`.

**Produces (`src/spend.ts`):**

```ts
export type ScopeType = 'all' | 'namespace' | 'actor' | 'owner' | 'provider' | 'model'
export type Metric = 'spend' | 'calls'
export type TimeWindow = 'hour' | 'day' | 'month'
export interface Scope { type: ScopeType; value: string | null }   // value is null only for 'all'
export function windowStart(now: number, w: TimeWindow): number     // UTC start of the current hour, day, or month
export function nextWindowStart(now: number, w: TimeWindow): number
export async function measure(db: Db, scope: Scope, metric: Metric, from: number, to: number): Promise<number>
export async function measureEach(db: Db, type: Exclude<ScopeType, 'all'>, metric: Metric, from: number, to: number): Promise<Map<string, number>>
export async function topBy(db: Db, scope: Scope, column: 'namespace' | 'actor_id', from: number, to: number, limit: number): Promise<{ key: string; spend: number; calls: number }[]>
export async function tokenSpend(db: Db, tokenId: string, from: number): Promise<number>
```

Rules: time range is `time >= from AND time < to`. `spend` is `SUM(cost_usd)`. `calls` counts rows with status `ok`, `failed`, or `aborted` (a rejected call is not a call). Scope columns: namespace → `namespace` (exact or prefix + `.`), actor → `actor_id`, owner → `owner_id`, provider → `provider`, model → `model`. `measureEach` groups by the column, leaves out null keys, and for `namespace` groups by the full namespace name. `topBy` orders by spend, then key.

**Tests:** window starts for a fixed time (`2026-03-15T13:47:10Z`: hour 13:00, day 15th 00:00, month 1st 00:00) and next starts (month rolls into April; December rolls into the next year); `measure` for each scope type and both metrics, with rows inside and outside the range and on both edges; namespace prefix covers `billing` and `billing.a.b` and not `billing2`; `calls` ignores `rejected`; empty result is `0` as a number; `measureEach` by actor and by namespace; `topBy` order and limit; `tokenSpend`; the migration creates the four tables; the two new settings return their defaults.

### Task 2: Budget caps in the call path

**Files:** create `src/budgets.ts`, `test/budgets.test.ts`; modify `src/pipeline.ts`.

**Produces:** `export async function checkBudgets(db: Db, token: AuthedToken, req: { namespace: string }, now: number): Promise<void>`; throws `fail('budget_exceeded', ...)`.

Rules:
- Called in `handleCall` after the scope checks and before routing. A rejected call writes its log row as today and does not use up the `request_id`.
- Token caps: `dailyCapUsd` against `tokenSpend` since the UTC day start, `monthlyCapUsd` since the month start. Reached means `spend >= cap`.
- Cap rules: every enabled `alert_rules` row with `kind = 'cap'` whose scope covers this call before routing: `all`; `namespace` (prefix rule, or `*` = this namespace); `actor` (value equals the token's actor id, or `*`); `owner` (value equals the token's owner id, or for a human token its actor id; `*` = this owner). `provider` and `model` caps are not checked here, because the model is not known yet: they are checked in routing by leaving out models whose provider or model cap is reached (`usableModels` gets an optional `blocked: { providers: Set<string>; models: Set<string> }` argument, filled by `export async function blockedByCaps(db, now)` in `budgets.ts`). If that leaves no candidate, the error is `budget_exceeded`, not `no_model_available`.
- Metric `calls` caps work the same way with the call count.
- Message: `The <day|month|hour> budget for <scope text> is used up.` Fix: `It resets at <ISO time of the next window start> UTC. An admin can raise the cap.` Scope text examples: `this token`, `namespace "billing"`, `actor "ci-bot"`, `the whole business`. The message never states amounts.

**Tests:** token daily cap reached → 429 `budget_exceeded`, log row `rejected` with that code, provider not called; just under the cap → 200; yesterday's spend does not count for the daily cap and does count for the monthly cap; a cap rule on `all`; on a namespace prefix (covers a child namespace, not a sibling); on actor `*` (one actor over, another under); on owner (agent token owned by that user); a disabled cap rule is ignored; an `alert` rule never blocks; a `calls` cap; a provider cap removes that provider's models and the call falls to another provider; a model cap with no other candidate → `budget_exceeded`; the `request_id` of a blocked call can be used again; the fix text holds the right reset time.

### Task 3: Alert rules and threshold checks

**Files:** create `src/alerts/rules.ts`, `src/alerts/evaluate.ts`, `src/email/types.ts`, `src/alerts/message.ts`, `test/alert-rules.test.ts`, `test/alerts.test.ts`; modify `src/pipeline.ts` (`Deps` gains `email: EmailSender | null` and `publicUrl: string | null`), `test/helpers.ts` (`makeDeps` sets both to null, and returns a `sent` array with a fake sender helper `withEmail()`).

**Produces:**

```ts
// src/email/types.ts
export interface EmailMessage { from: string; to: string[]; subject: string; text: string; html: string }
export interface EmailSender { name: string; send(m: EmailMessage): Promise<void> }   // throws EmailError
export class EmailError extends Error {}   // message is safe to store: HTTP status or error name only

// src/alerts/rules.ts  (admin functions; throw AdminInputError from catalog/admin.ts)
export async function createAlertRule(db, r: NewAlertRule, now): Promise<string>
export async function updateAlertRule(db, id, patch: Partial<NewAlertRule>): Promise<void>
export async function deleteAlertRule(db, id): Promise<void>        // also deletes its alert_state rows
export async function setUnusualSettings(db, s: { enabled: boolean; multiplier: number; floorUsd: number }, now): Promise<void>

// src/alerts/evaluate.ts
export const ALERT_EMAIL_COOLDOWN_MS = 60 * 60 * 1000
export async function evaluateRules(deps: Pick<Deps, 'db' | 'now' | 'email' | 'publicUrl'>, from: string | null): Promise<{ breaches: number; recoveries: number; emails: number }>

// src/alerts/message.ts
export function alertEmail(a: AlertFacts, publicUrl: string | null): { subject: string; text: string; html: string }
```

Rule validation: name 1 to 100 characters; kind, scope type, metric, window from the lists above; scope value null only for `all`; a namespace value matches the namespace pattern or is `*`; threshold finite and above 0; recipients are 0 to 20 strings that look like an email address (`^[^@\s]+@[^@\s]+\.[^@\s]+$`); a rule needs at least one recipient or `notify_owner`.

Evaluation, for each enabled rule and each scope value it covers (`measureEach` for `*`, plus every state row of the rule so a cleared scope is seen):
- `value >= threshold` and not breached in this window → state breached, event `breach`, send email.
- still breached, same window → no new event. Send another email only if `last_email_at` is over one hour ago.
- was breached, and now `value < threshold` or the window has changed → state cleared, event `recovery`, send a recovery email. A new window with `value >= threshold` records the recovery and then a new breach.
- Recipients: the rule's list, plus the owner's email when `notify_owner` is 1: for scope `owner` the user with that id; for scope `actor` the `owner_id` found on that actor's newest log row, or the actor itself when it is a user id. Duplicates are removed. No recipients, no sender, or no `from` address → event is recorded with `emailed: 0` and `email_error` of `no recipients`, `email is not set up`.
- A send that throws → `emailed: 0`, `email_error` = the `EmailError` message or `send failed`; `last_email_at` is not updated, so the next run tries again.
- Email text (plain and HTML, HTML values escaped): rule name, metric and window, the value and the threshold, the scope, the top 5 namespaces and top 5 actors behind it (`topBy`), and a link `<publicUrl>/admin/logs?from=<window start>&to=<now>&<scope type>=<scope value>` (left out when `publicUrl` is null). Subject: `[AI Gateway] <rule name>: <scope text> passed <threshold> <unit>` and for recovery `[AI Gateway] Cleared: <rule name> (<scope text>)`. Money is shown as `$12.34`.

**Tests:** each validation message; create, update, delete (state rows gone); first breach sends one email with the facts above; a second run 10 minutes later with higher spend sends nothing (brief section 10); a run 61 minutes later, still over, sends one more; value under threshold → no event; breach then next window with no spend → one recovery email and state cleared; next window still over → recovery and breach; scope `*` by actor: two actors over, one under → two events with separate cooldowns; `notify_owner` adds the agent owner's email once; no sender → event with `email is not set up`; a sender that throws → event with the error, and the next run sends; a disabled rule does nothing; a `cap` rule also alerts; the HTML escapes `<` in a rule name; the link holds the scope and window; `calls` metric text has no `$`.

### Task 4: Unusual usage

**Files:** create `src/alerts/unusual.ts`, `test/unusual.test.ts`.

**Produces:** `export async function evaluateUnusual(deps, from: string | null): Promise<{ alerts: number; emails: number }>` and `export function isUnusual(current: number, history: number[], multiplier: number, floorUsd: number): boolean`.

Rules:
- Runs only when `alerts.unusual.enabled`, and only when the oldest `call_logs` row is at least 7 days old.
- Looks at the last complete UTC hour `[h - 1h, h)`. For each namespace (full name) and each actor with spend in that hour: history is the spend in the same hour 1, 2, 3, and 4 weeks earlier. A week that is before the oldest log row is left out. Fewer than 2 history values → skip.
- Unusual when `current > mean + multiplier * sd` and `current > floorUsd`. `sd` is the population standard deviation.
- One alert per key per hour checked: state key `unusual|namespace|<name>` or `unusual|actor|<id>`, with `window_start` = the hour checked. Event kind `unusual`. Email goes to every user with role `admin`, plus the owner for an agent actor. Subject `[AI Gateway] Unusual spend: <scope text>`. Body: the hour, the amount, the usual amount (mean), the limit used, top 5 namespaces and actors, and the link.

**Tests:** `isUnusual` table (flat history and a jump; a jump under the floor; equal to the limit is not unusual; history of zeros with a jump over the floor; multiplier 0 edge); no alert with 6 days of history; alert with 4 weeks of flat history and a jump, email to admins; the same hour checked twice sends once; an actor that is an agent also emails the owner; a namespace with spend under the floor is skipped; only 1 history week → skipped; setting `enabled: false` → nothing; a changed multiplier and floor are used.

### Task 5: Email senders

**Files:** create `src/email/resend.ts`, `src/email/postmark.ts`, `src/email/ses.ts`, `src/email/smtp.ts`, `src/email/index.ts`, `test/email.test.ts`; modify `src/config.ts` (reads the new variables), `packages/gateway/package.json` (dependencies `aws4fetch`, `nodemailer`, dev `@types/nodemailer`; versions at least 7 days old), `.env.example`.

**Produces:** `resendSender(apiKey, fetchFn)`, `postmarkSender(serverToken, fetchFn)`, `sesSender({ accessKeyId, secretAccessKey, sessionToken?, region }, fetchFn)`, `smtpSender(url)` (Node only), and in `index.ts` `pickHttpSender(env: EmailEnv, fetchFn): EmailSender | null` (never SMTP, so it runs on Workers). `readConfig` returns `publicUrl`, `emailFrom`, and an `email: EmailEnv` object. `src/server.ts` picks SMTP itself when `SMTP_URL` is set and no HTTP credential comes first.

Request shapes (check each against the provider's current API docs before coding, and say in the report what was checked):
- Resend: `POST https://api.resend.com/emails`, `Authorization: Bearer <key>`, JSON `{ from, to: [..], subject, text, html }`.
- Postmark: `POST https://api.postmarkapp.com/email`, headers `X-Postmark-Server-Token`, `Accept: application/json`, JSON `{ From, To: "a@x,b@y", Subject, TextBody, HtmlBody, MessageStream: "outbound" }`.
- SES v2: `POST https://email.<region>.amazonaws.com/v2/email/outbound-emails`, signed with SigV4 by `aws4fetch` (service `ses`), JSON `{ FromEmailAddress, Destination: { ToAddresses }, Content: { Simple: { Subject: { Data }, Body: { Text: { Data }, Html: { Data } } } } }`.
- SMTP: `nodemailer.createTransport(url)`, `sendMail({ from, to, subject, text, html })`.

A non-2xx answer or a network error throws `EmailError` with `HTTP <status>` or `network error`. The answer body is never put in the error. Each HTTP send has a 15-second timeout (named constant). `PUBLIC_URL` must be an `http://` or `https://` URL with no trailing slash kept; `EMAIL_FROM` must look like an address or `Name <address>`; a bad value is a config error with a clear message.

**Tests:** each HTTP sender's URL, headers, and JSON body against a fake `fetch`; the SES request has an `authorization` header that starts with `AWS4-HMAC-SHA256` and an `x-amz-date` header, and no secret in the URL; a 401 answer with a body that holds the key → `EmailError('HTTP 401')` with no body text; a rejected fetch → `network error`; `pickHttpSender` order and null when nothing is set; `readConfig` accepts and rejects the new variables; SMTP is not unit-tested (it needs a socket) and is covered by the Mailpit check in Task 6.

### Task 6: `runJobs`, retention, key retirement, server wiring, Mailpit check

**Files:** create `src/jobs.ts`, `test/jobs.test.ts`; modify `src/server.ts`, `.env.example`, `docs/superpowers/plans/` notes.

**Produces:**

```ts
export const JOBS: { name: string; everyMs: number; run(deps: JobDeps): Promise<unknown> }[]
export async function runJobs(deps: JobDeps, only?: string[]): Promise<Record<string, { ran: boolean; ok?: boolean; error?: string }>>
```

Jobs: `catalog-sync` (every `CATALOG_SYNC_INTERVAL_MS`, `syncCatalog`), `alerts` (every 5 minutes: `evaluateRules` then `evaluateUnusual`, with `from` = `deps.emailFrom`), `retire-keys` (daily: every `draining` key whose `drain_until` has passed becomes `retired`), `retention` (daily: delete `call_logs` older than `logs.retention_days`, `request_ids` older than `REQUEST_ID_WINDOW_MS`, `alert_events` older than the same retention).

Rules: a job runs when `now - last_run >= everyMs` and it can take the lock. The lock is one conditional write on `job_runs` (`locked_until < now`), held for a named lock time (10 minutes), so two processes or two schedulers do not run the same job together. A job that throws is recorded as `{ ran: true, ok: false, error }` with the error name only, its `last_run` is still updated, and the other jobs still run. `only` runs the named jobs now, ignoring `last_run` but not the lock.

`src/server.ts`: builds the email sender and `publicUrl` into `deps`, calls `runJobs` once a minute with `setInterval` (named constant), and never lets a rejected run crash the process.

**Tests:** first call runs all four; a second call a minute later runs none; after 5 minutes only `alerts`; a held lock skips the job; an expired lock is taken; a throwing job does not stop the others and stores only the error name; `only: ['retention']` runs it now; retention deletes old rows of the three tables and keeps new ones; a changed `logs.retention_days` is used; key retirement only touches draining keys past their time.

**Live check (coordinator):** start Mailpit (`public.ecr.aws/supabase/mailpit:v1.22.3`, SMTP 1025, web 8025), the fake provider, and the gateway with `SMTP_URL=smtp://localhost:1025`, `EMAIL_FROM`, `PUBLIC_URL`. Create an alert rule ($0.000001 per day, whole business), make one call, run the `alerts` job: Mailpit holds exactly one message. Make a second call and run the job again: still one message. This is the brief's section 10 check.

## Done when

- All tests pass on SQLite and on Postgres; the type check is clean.
- The Mailpit check shows one email, then none inside the hour.
- The three "Must do in Plan 3" items of the Plan 1 notes and the two of the Plan 2 notes are done or stated in the notes with a reason.
