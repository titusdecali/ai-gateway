# AI Gateway

AI Gateway is a self-hosted HTTP service that sits between your apps and your AI providers. Your apps send it calls with a gateway token. The gateway picks a model, calls the provider with the real key, logs every call, and emails you when spend passes a limit. The provider keys stay inside the gateway, encrypted.

## Who it is for

- A **tech lead or consultant** who installs it for a business and sets the budgets, alerts, and rules.
- **Engineers** and **agents** that call it. They hold a gateway token, never a provider key.
- **Finance or management** who read the dashboard and get the alert emails.

It runs on Docker, a plain VM, Railway, Vercel, Cloudflare Workers, and the big clouds. See [the host guides](docs/hosts/docker.md).

## Deploy to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/titusdecali/ai-gateway)

Deploys the gateway, dashboard and a D1 database to your Cloudflare account. Nothing to type: click Deploy, then Visit, then create your owner account. See [docs/hosts/cloudflare.md](docs/hosts/cloudflare.md).

## Quick start (about 15 minutes, with Docker)

You need Docker with the Compose plugin and one provider key (for example from OpenRouter).

1. Make your env file and two secrets.

   ```
   cd deploy
   cp .env.example .env
   openssl rand -base64 32   # paste into GW_MASTER_KEY in deploy/.env
   openssl rand -hex 24      # paste into POSTGRES_PASSWORD in deploy/.env
   ```

   Keep `GW_MASTER_KEY` somewhere safe. Without it, stored provider keys cannot be read.

2. Start it. The first build takes a few minutes.

   ```
   docker compose up -d --build
   ```

   Expected: `postgres` and `gateway` show as healthy in `docker compose ps`, and `curl http://localhost:8787/healthz` prints `{"ok":true}`.

3. Read the one-time setup code from the log.

   ```
   docker compose logs gateway | grep "Setup code"
   ```

   Expected: `Setup code: ABCD-EFGH (open http://localhost:8787/admin to finish setup)`.

4. Open http://localhost:8787/admin. The setup wizard has five steps: type the setup code, your email, and your name; add your first provider key; approve models from the catalog; register your first namespace (for example `billing.invoice-summary`); then make a call. The last step shows a working snippet in curl, TypeScript, and Python, with a gateway token in it. Type the provider key into the wizard yourself. Do not put it in a file.

5. Run the `curl` snippet from the wizard. It looks like this:

   ```
   curl http://localhost:8787/v1/run \
     -H "Authorization: Bearer gw_..." -H "Content-Type: application/json" \
     -d '{"envelope_version":"1","namespace":"billing.invoice-summary","tier":"cheapest","request_id":"'"$(uuidgen)"'","input":{"messages":[{"role":"user","content":"Say hi"}]}}'
   ```

   Expected: a JSON answer with the model's text, `model`, and `usage.cost_usd`. Then open **Logs** in the dashboard. You see one row, with the namespace, who called, the model, and the cost.

If a step does not give the expected result, the page for that part says what to do. Start with [docs/hosts/docker.md](docs/hosts/docker.md).

Want an agent to do the setup? Paste [SETUP_PROMPT.md](SETUP_PROMPT.md) into your coding agent. It stops and hands you every secret.

## How it fits together

```mermaid
flowchart LR
  subgraph Callers
    A[Apps and agents]
    E[Engineers with the gw CLI]
  end
  A -->|gateway token| G
  E -->|short-lived token| G
  subgraph G[Gateway]
    R[Router and tiers<br/>catalog, fallback]
    RB[Rule block<br/>caps and content rules]
    V[(Vault<br/>encrypted provider keys)]
    L[(Call log<br/>one row per call)]
    AL[Alerts and caps<br/>email]
    D[Dashboard and admin API]
  end
  R --> RB
  RB --> V
  V -->|real provider key| P[Providers<br/>OpenRouter, OpenAI, Anthropic, Google, ZenMux]
  R --> L
  L --> AL
  AL -->|email| M[Finance and owners]
  L --> D
```

A call comes in with a token, a namespace, and a tier. The gateway checks the token, the caps, and the rules, picks a model, takes the provider key from the vault, calls the provider (and falls back to the next model if it fails), writes one log row, and returns the answer. Alerts and caps read the log.

## The honest limit

Read this before you hand out tokens.

- **A gateway token has spending power.** An engineer who holds one can spend money through the gateway, up to the token's namespaces, tiers, and caps. They cannot read or leak the provider key. Because the token can spend, **caps and alerts are the real guard.** Set a daily and a monthly cap on every token that can reach a paid model, add cap rules for the whole business, and set a limit at each provider too. Caps count recorded spend only, so they can undercount. See [docs/budgets-and-alerts.md](docs/budgets-and-alerts.md).
- **A tool that cannot use a custom base URL cannot use the gateway.** The gateway only works where the caller can point at its address and send a token. Do not solve this by handing out the raw provider key. That removes the vault, the log, and the caps. Use a tool that accepts a base URL, or put a small proxy in front of that tool.
- **The gateway does not read prompts or answers into its log.** It also cannot see what a caller does with an answer. Rules check the request only, and they have gaps. See [docs/rules.md](docs/rules.md) and [docs/security.md](docs/security.md).

## What has been tested for real

| Part | Status |
|---|---|
| The gateway test suite (SQLite and Postgres 16), and the dashboard, CLI, TypeScript helper, and Python helper unit tests | Run, passing |
| `docker compose up` (gateway, Postgres, Mailpit), the setup wizard in a headless browser from setup code to a logged test call | Run on a build machine, with a local fake provider |
| This quick start, step by step | Steps 1 to 3 as written on a real `docker compose` project. The wizard's work (setup code, provider key, catalog sync, model approval, namespace, token, one call, the log row) through the admin API. A stop and start that kept the data. A local stand-in server took the place of a real provider, and the browser wizard itself was not run. |
| An alert email through SMTP to Mailpit | Run |
| The Vercel bundle under Node against a local Postgres | Run. The Vercel build, rewrite rule, and cron call were not tried on Vercel. |
| The Worker under `wrangler dev --local` with a local D1 | Run. A real Cloudflare deploy was not run. |
| Any real AI provider (OpenRouter, OpenAI, Anthropic, Google, ZenMux) | **Not run.** Adapters were built from the providers' documentation and recorded answer shapes. |
| Sign-in with Google, Microsoft, or Okta | **Not run** |
| Email through Resend, Postmark, or Amazon SES | **Not run** |
| AWS KMS and Google Cloud KMS master keys | **Not run** |
| A deploy to Cloudflare, Vercel, Railway, AWS, Google Cloud, Azure, or Fly | **Not run** |
| `ccusage` on a real machine (`gw usage import`) | **Not run.** The importer accepts the three JSON shapes in ccusage's docs. |
| A judge model call (chat or Jev adapter) | **Not run** |

[docs/first-real-run.md](docs/first-real-run.md) is the owner's checklist for the rows marked not run. Do these checks with real keys before you rely on the gateway in production.

## Documentation

Calling and using the gateway:

- [docs/envelope.md](docs/envelope.md): the request format, streaming, the OpenAI-format endpoint, error codes, examples in curl, TypeScript, and Python.
- [docs/cli.md](docs/cli.md): the `gw` command line tool.
- [docs/local-usage.md](docs/local-usage.md): reporting local coding agent usage.

Running and setting it up:

- [docs/integrating.md](docs/integrating.md): the steps to bring the gateway into a company, from install to every app calling through it.
- [docs/dashboard.md](docs/dashboard.md): the Overview page, written reports, Korean and English, and the theme.
- [docs/configuration.md](docs/configuration.md): environment variables, first-time setup, keys, namespaces, users, tokens.
- [docs/sign-in.md](docs/sign-in.md): the setup code, email codes, and single sign-on.
- [docs/tiers-and-catalog.md](docs/tiers-and-catalog.md): the model catalog, the five tiers, and fallback.
- [docs/budgets-and-alerts.md](docs/budgets-and-alerts.md): caps, alerts, and what the numbers cannot do.
- [docs/rules.md](docs/rules.md): content rules and the judge.
- [docs/security.md](docs/security.md): what is stored, what is logged, and what to watch.
- [docs/adding-a-provider.md](docs/adding-a-provider.md): add a provider adapter and a catalog source.

Hosts (one page each): [Docker](docs/hosts/docker.md), [a plain VM](docs/hosts/vm.md), [Railway](docs/hosts/railway.md), [Vercel](docs/hosts/vercel.md), [Cloudflare](docs/hosts/cloudflare.md), [AWS](docs/hosts/aws.md), [Google Cloud](docs/hosts/gcp.md), [Azure](docs/hosts/azure.md), [Fly.io](docs/hosts/fly.md).

Project files:

- [docs/first-real-run.md](docs/first-real-run.md): checks that need a real key or account.
- [DECISIONS.md](DECISIONS.md): choices made where the spec was open, and what was cut.
- [SETUP_PROMPT.md](SETUP_PROMPT.md): a prompt for a coding agent that sets the gateway up.
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md), and the [LICENSE](LICENSE).

## Packages

| Folder | What it is |
|---|---|
| `packages/gateway` | The gateway: HTTP service, database, jobs. |
| `packages/dashboard` | The web dashboard at `/admin`. |
| `packages/cli` | The `gw` command. |
| `packages/sdk-ts` | A small TypeScript helper. |
| `packages/sdk-py` | A small Python helper. |
| `deploy` | Dockerfile, compose file, and host files. |
