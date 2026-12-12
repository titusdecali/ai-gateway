# AI Gateway

AI Gateway sits between your apps and your AI providers, such as OpenRouter, OpenAI and Anthropic. Your apps call the gateway instead of the provider. The gateway picks a model, keeps your provider keys locked away, counts what every call costs, and emails you when spending passes a limit you set.

You install it once, in your own Cloudflare account or on any server. It takes about five minutes, and you do not need to write code.

![The Overview page: spend over time, by app and by model](docs/screenshots/page-overview.jpg)

## Who it is for

- **The owner or consultant** who sets it up for a business, and sets spending limits and alerts.
- **Developers and automated apps** that call it. Each one gets its own access key and never sees the provider key.
- **Finance or managers** who read the dashboard and get the alert emails.

## Set it up in five minutes (Cloudflare)

You need a free Cloudflare account and a key from your AI provider. If you do not have a provider yet, [OpenRouter](https://openrouter.ai/settings/keys) gives one key for most AI models.

1. Click this button, then click **Deploy** on Cloudflare's page. Nothing needs to be typed there.

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/titusdecali/ai-gateway)

2. When Cloudflare says your Worker is live, click **Visit**. The setup page opens. Do the next steps within an hour. After that, setup asks for a code from the Worker's log, so a stranger cannot take over your gateway.

3. **Create your account.** Type your name and email. Press **Suggest a strong password** and let your browser save it. Then press **Create account**.

   ![Step 1: create your account](docs/screenshots/setup-1-claim.jpg)

4. **Add your AI provider key.** Pick your provider, open the **Get a key** link, create a key there, and paste it. The gateway stores it encrypted and never shows it again.

   ![Step 2: add your AI provider key](docs/screenshots/setup-2-key-filled.jpg)

5. **Choose the models your team can use.** **Allow all models** is the simple choice. **Choose models** lets you turn models on one by one.

   ![Step 3: choose the models](docs/screenshots/setup-3-models.jpg)

6. **Connect your first app.** Give it a name, such as "Website chat", and press **Create app and send a test message**. You get an access key and the gateway address. Paste both into any app that asks for an OpenAI key and address, or give them to whoever builds the app. The app gets a $20 monthly spending limit, which you can change.

   ![Step 4: connect your first app](docs/screenshots/setup-5-done.jpg)

7. Press **Go to your dashboard**. Every call your apps make now shows up there with its cost.

The screenshots come from a test gateway, so they show a test provider instead of OpenRouter.

### Prefer Docker or your own server?

```
cd deploy
cp .env.example .env
openssl rand -base64 32   # paste into GW_MASTER_KEY in deploy/.env, and keep a copy somewhere safe
openssl rand -hex 24      # paste into POSTGRES_PASSWORD in deploy/.env
docker compose up -d --build
```

Then open http://localhost:8787 within an hour and follow the same four steps. The full guide is [docs/hosts/docker.md](docs/hosts/docker.md). Guides for [a plain VM](docs/hosts/vm.md), [Railway](docs/hosts/railway.md), [Vercel](docs/hosts/vercel.md), [AWS](docs/hosts/aws.md), [Google Cloud](docs/hosts/gcp.md), [Azure](docs/hosts/azure.md) and [Fly.io](docs/hosts/fly.md) follow the same pattern.

Want a coding agent to do the setup? Paste [SETUP_PROMPT.md](SETUP_PROMPT.md) into it. It stops and hands you every secret.

## What you can do in the dashboard

**See every call.** The Calls page lists each call: which app made it, the model that answered, how much text it used, and what it cost. Open a call to see the details, including any backup model the gateway switched to.

![The Calls page with one call opened](docs/screenshots/page-logs-detail.jpg)

**Give each app its own access key, with a spending limit.** The Access page adds an app the same way setup does, and shows every key with how much of its limit it has used.

![Access keys and their spending limits](docs/screenshots/page-access-tokens.jpg)

**Pick how apps choose models.** Each app asks for a model choice, such as Cheapest or Fast and smart. The gateway picks the best allowed model that fits, and switches to a backup if one fails.

![Model choices](docs/screenshots/page-models-tiers.jpg)

**Get an email before spending gets out of hand.** Alerts email you when spending passes an amount you set. A spending limit also blocks calls until the next day or month, and shows how much of it is used. Emails need an email service, Resend or Postmark. Add it on the **Settings** page: paste its key and a From address, and press **Save and send a test email** to see one arrive. See [docs/budgets-and-alerts.md](docs/budgets-and-alerts.md).

![Alerts and spending limits](docs/screenshots/page-alerts.jpg)

The dashboard works on phones and in Korean and English.

<img src="docs/screenshots/setup-5-done-phone.jpg" alt="Setup on a phone" width="260">

**Ask about your usage.** Press **Ask** (or `/`) on any page and type a question, such as "What did we spend this week, by app?". The answer comes with a chart when that helps. It uses your own provider keys, and an admin turns it on in **Settings**. See [docs/dashboard.md](docs/dashboard.md).

![Ask: a question answered with a chart](docs/screenshots/page-ask.jpg)

## For developers

Your app sends calls to the gateway's address with its access key. Any OpenAI-compatible client works: point its base URL at the gateway and add two headers for the app and the model choice. The setup page shows example code in curl, TypeScript and Python, and [docs/envelope.md](docs/envelope.md) has the full request format.

```
curl https://your-gateway.workers.dev/v1/run \
  -H "Authorization: Bearer gw_..." -H "Content-Type: application/json" \
  -d '{"envelope_version":"1","namespace":"website-chat","tier":"cheapest","request_id":"'"$(uuidgen)"'","input":{"messages":[{"role":"user","content":"Say hi"}]}}'
```

In the API, an app is called a namespace, an access key is a gateway token, and a model choice is a tier.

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

Read this before you hand out access keys.

- **An access key can spend money.** Whoever holds one can spend through the gateway, up to the apps, model choices and spending limits on that key. They cannot read or leak the provider key. Because the key can spend, **spending limits and alerts are the real guard.** Set a daily and a monthly limit on every key that can reach a paid model, add limits for the whole business, and set a limit at each provider too. Limits count recorded spend only, so they can undercount. See [docs/budgets-and-alerts.md](docs/budgets-and-alerts.md).
- **A tool that cannot use a custom base URL cannot use the gateway.** The gateway only works where the caller can point at its address and send an access key. Do not solve this by handing out the raw provider key. That removes the vault, the log, and the caps. Use a tool that accepts a base URL, or put a small proxy in front of that tool.
- **The gateway does not read prompts or answers into its log.** It also cannot see what a caller does with an answer. Rules check the request only, and they have gaps. See [docs/rules.md](docs/rules.md) and [docs/security.md](docs/security.md).

## What has been tested for real

| Part | Status |
|---|---|
| The gateway test suite (SQLite and Postgres 16), and the dashboard, CLI, TypeScript helper, and Python helper unit tests | Run, passing |
| Every dashboard screen, desktop and phone, through the whole setup | Run in a browser with `scripts/screens.mjs` and reviewed screen by screen |
| `docker compose up` (gateway, Postgres, Mailpit) | Run on a build machine, with a local test provider |
| The Docker setup, step by step | The earlier five-step setup was run on a real `docker compose` project in November. The new four-step setup was run on a local server and on Cloudflare, not yet in Docker. |
| An alert email through SMTP to Mailpit | Run |
| The Vercel bundle under Node against a local Postgres | Run. The Vercel build, rewrite rule, and cron call were not tried on Vercel. |
| Cloudflare Workers with D1 | A real deploy with no secret set, the setup in the browser, the database setup, and the scheduled jobs: run. The Deploy to Cloudflare button's own GitHub step failed with an error on Cloudflare's side, so the button is not proven end to end yet. |
| OpenRouter | Run on free models: the model list, a plain and a streamed call, token counts and the log rows (`scripts/real-run.mjs`). A paid model's cost is not checked yet. |
| OpenAI, Anthropic, Google, ZenMux | **Not run.** Adapters were built from the providers' documentation and recorded answer shapes. |
| Sign-in with Google, Microsoft, or Okta | **Not run** |
| Email through Resend, Postmark, or Amazon SES | **Not run** |
| AWS KMS and Google Cloud KMS master keys | **Not run** |
| A deploy to Vercel, Railway, AWS, Google Cloud, Azure, or Fly | **Not run** |
| `ccusage` on a real machine (`gw usage import`) | **Not run.** The importer accepts the three JSON shapes in ccusage's docs. |
| An AI check model call (chat or Jev adapter) | **Not run** |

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
