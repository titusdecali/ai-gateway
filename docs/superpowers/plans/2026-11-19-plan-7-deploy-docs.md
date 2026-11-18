# AI Gateway Plan 7: Deploy Files, Hosts, Docs

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** A person who has never seen this repo can deploy the gateway on their host in 15 minutes, make a first logged call, and find every answer in the docs. The repo is ready to be made public.

**Spec:** brief sections 8, 9, 10; design sections 9, 11, 12. Read all the notes files in `docs/superpowers/plans/` first: each has a "Must do in Plan 7" list, and their decisions and limits are the source for `DECISIONS.md` and the docs.

## Global Constraints

- Work on branch `plan-7-deploy-docs`. Implementers do not commit; the coordinator commits.
- Docs audience: a tech lead or consultant who installs the gateway for a business, and the engineers who then call it. They know how to run a container and set an environment variable. They do not know this codebase. Write for them: plain English, short sentences, the exact command, the expected output, and what to do when it differs.
- Every command and snippet in the docs is run once before it is written down. A snippet that could not be run says so.
- No real secret, real company, or personal detail anywhere in the repo. Example values look like `gw_...`, `sk-...`, `example.com`.
- Nothing in this plan deploys anything to a real host or uses a real provider key. Checks that need either are listed in `docs/first-real-run.md` for the owner to do.
- Environment variables stay limited to secrets and per-host values. The full list lives in one place, `docs/configuration.md`, and `.env.example` matches it.
- Licence: MIT, in `LICENSE`, with the year and "AI Gateway contributors".

## Tasks

### Task 1: Docker and compose

`deploy/Dockerfile` (multi-stage: build the dashboard and the gateway, run as a non-root user, `tini`-less Node 22 slim image, health check on `/healthz`), `deploy/docker-compose.yml` (gateway + Postgres 16 + an optional Mailpit under a `dev` profile, named volume, `GW_MASTER_KEY` and the database password read from an `.env` file that the guide tells the person to create), a `.dockerignore`. The gateway must run from built JavaScript in the image, not through `tsx`: add a `build` script to `packages/gateway` (bundle with `esbuild`, already installed through `tsx`, or `tsc` with `outDir`) and a `start` script. `/healthz` also checks the database with one cheap query and answers 503 when it fails. Shutdown: on `SIGTERM` stop taking requests, wait up to 25 seconds for open calls and deferred log writes, then exit. Migrations take a lock so two containers starting together do not both run them (`pg_advisory_xact_lock` on Postgres).
**Check:** `docker compose up` on a clean machine state starts the gateway; the setup code appears in `docker compose logs gateway`; the wizard runs; a `curl` call returns an answer and a log row; `docker compose down` and `up` keeps the data.

### Task 2: Cloudflare Workers and D1

`packages/gateway/src/worker.ts` (Workers entry: `fetch` and `scheduled` handlers; `defer` is `ctx.waitUntil`; D1 through `kysely-d1` or a small D1 dialect; master key and email credentials from Worker secrets; the dashboard served from Workers static assets), `deploy/wrangler.jsonc`, a D1 migration path (`migrate()` without interactive transactions on D1: run each migration's statements with `db.batch`), insert batch sizes that fit D1's 100 bound parameters, and the score pass in bounded batches. SMTP is not available on Workers; the guide says to use Resend, Postmark, or SES.
**Check:** `wrangler dev` runs the Worker locally against a local D1 database; the wizard and one call work; the scheduled handler runs `runJobs`. A deploy to a real account is the owner's step.

### Task 3: Vercel, Railway, and other hosts

`deploy/vercel.json` with a Node function entry and a cron entry that calls a protected `POST /internal/jobs` route (guarded by a `CRON_SECRET` header value compared in constant time); `deploy/railway.json` (Dockerfile build, health check path, the variables to set); short notes for AWS (ECS or App Runner with RDS, EventBridge for jobs when more than one task runs), GCP (Cloud Run with Cloud SQL, Cloud Scheduler), Azure (Container Apps), Fly, and a plain VM (compose behind Caddy). Each note states which scheduler calls the jobs and that Postgres must not sit behind a transaction-mode pooler unless `prepare: false` is set (add that option, driven by a `?pgbouncer=true` query value on `DATABASE_URL`).
**Check:** the files parse; the jobs route works in tests; nothing is deployed.

### Task 4: Master key from AWS KMS and GCP KMS

`src/vault.ts` gets two more `MasterKey` drivers behind the same interface: `aws-kms` (wrap and unwrap the per-secret data key with KMS `Encrypt`/`Decrypt` over HTTPS, signed by `aws4fetch`) and `gcp-kms` (the REST `encrypt`/`decrypt` calls with a service-account token). Selected by `GW_MASTER_KEY` forms `aws-kms:<key arn>` and `gcp-kms:<key resource name>`. The stored format gains a version marker and the provider key's row id and provider name as additional authenticated data, with a migration path for rows written by Plans 1 to 6. Master key rotation: `pnpm --filter @ai-gateway/gateway rotate-master-key` re-wraps every data key.
**Check:** unit tests with a fake `fetch` for both KMS drivers; old rows still decrypt; rotation test.

### Task 5: Docs

- `README.md`: what it is in three sentences; who it is for; the 15-minute quick start with Docker; an architecture diagram (Mermaid) of callers, gateway, vault, providers, logs, alerts; the honest limit from brief section 5.3 in its own section; links to every doc; a status table of what is tested for real and what is tested only against recorded shapes.
- `docs/envelope.md`: the full request format for both endpoints, every error code with its status, cause, and fix, streaming, and examples in curl, TypeScript, and Python.
- `docs/configuration.md`: every environment variable and every setting in the admin UI.
- `docs/tiers-and-catalog.md`, `docs/budgets-and-alerts.md`, `docs/rules.md`, `docs/sign-in.md` (setup code, email codes, Google, Microsoft with the `xms_edov` claim, Okta), `docs/cli.md`, `docs/local-usage.md` (ccusage), `docs/adding-a-provider.md` (an adapter and a catalog source, with a worked example), `docs/security.md` (what is encrypted, what is hashed, what is logged, the threat notes from the reviews, how to report a problem).
- `docs/hosts/`: one page per host from Tasks 1 to 3.
- `docs/first-real-run.md`: the checks that need a real key or a real account, as a checklist for the owner: one real call per provider, the OpenRouter bring-your-own-key cost, Google's output limit field, Anthropic's header, each judge adapter, ccusage on a real machine, OIDC with each provider, a real email sender, a Workers deploy.
- `DECISIONS.md`: every choice the brief left open, from the "Choices made" lists and the notes files, grouped by area, each with its reason and its cost. Every brief requirement that was cut or reduced, with the reason: text logging per namespace is a setting with no recording yet; the Anthropic adapter is text only; speed has no feed; and the others the notes list.
- `SETUP_PROMPT.md`: a prompt a person pastes into a coding agent. It tells the agent to ask which host, follow that host's guide, create the master key, start the gateway, read the setup code, and stop for the person at each secret: the person types every provider key and every password into the wizard or the host's secret store themselves, and the agent never asks for one, never prints one, and never puts one in a file or a command. It ends with the first logged call and where to look next.
- `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`, `CHANGELOG.md` with a 0.1.0 entry.

### Task 6: Brief section 10 checks and the cleanup list

Run every "Done when" line of brief section 10 against `docker compose up` and write the commands and outputs into `docs/superpowers/plans/2026-11-19-plan-7-notes.md`. Go through each notes file's "Must do in Plan 7" list: do it, or move it to `DECISIONS.md` as a known limit with the reason. Remove code written twice where the notes name it. Make the root `pnpm test`, `pnpm typecheck`, and `pnpm build` cover every package. Add a GitHub Actions workflow that runs tests on SQLite and Postgres, the type checks, and the builds on each push.

## Done when

- Every line of brief section 10 is shown to pass, or is listed in `DECISIONS.md` with the reason.
- A person following `README.md` on a machine with Docker gets a logged call without reading anything else.
- `DECISIONS.md` and `docs/first-real-run.md` exist and are complete.
