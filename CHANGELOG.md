# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

Tested with a local fake provider. No real model has written a report yet.

### Added

- **Overview: vs previous.** Totals show the change against the range just before. Highlight cards name the largest changes.
- **Overview: charts.** A usage line that reads new numbers every 15 seconds, with the previous range as a dashed line. Spend per namespace as lines or as bars, with one colour per namespace, "N more namespaces", and "No namespace".
- **Written reports.** A report on the Overview numbers and questions about them, written by a model the gateway calls. Off by default. Logged under `gateway.insights`. Limit of 30 answers an hour per person.
- **Korean.** The dashboard shows English or Korean. It follows the browser's language on the first visit.
- **Provider logos** on the Overview page.
- **Docs.** `docs/integrating.md` and `docs/dashboard.md`.

### Changed

- **Dashboard look.** Dark by default, with a light theme. Theme and language buttons at the top right of every screen. New logo.
- **Overview report API.** `GET /admin/api/overview` also returns `previous` (totals and series for the range before). Calls with no namespace use the series key `""`.
- **Demo data** covers 60 days.

## 0.1.0

First release. Everything here was tested with fake providers and local stand-ins. The checks that need a real key or account are in [docs/first-real-run.md](docs/first-real-run.md).

### Added

- **Gateway.** One HTTP service for AI calls. Native endpoint `POST /v1/run` and OpenAI-format endpoint `POST /v1/chat/completions`, both with streaming. `GET /v1/models` and `GET /v1/tiers`. Stable JSON errors with a `fix` hint. `GET /healthz` checks the database.
- **Router and catalog.** Providers: OpenRouter, OpenAI, Anthropic (text only), Google, ZenMux. A catalog sync every 6 hours, five tiers (`free`, `cheapest`, `fast-cheap`, `fast-smart`, `smartest`), up to two fallbacks, pinned models and per-namespace tier settings, price and score sources shown with each number.
- **Vault.** Provider keys encrypted per key, bound to their row and provider. Master key from `GW_MASTER_KEY`, AWS KMS, or Google Cloud KMS. Master key rotation command. Gateway tokens stored as hashes, with namespace, tier, and model scopes, expiry, and daily and monthly caps.
- **Monitoring.** One log row per call, cost from the provider or computed from catalog prices, an attempt trail, CSV export, retention (400 days default, 32 days least).
- **Budgets and alerts.** Cap and alert rules by business, namespace, actor, owner, provider, or model. Unusual-usage alerts. Email through Resend, Postmark, SMTP, or Amazon SES.
- **Rule block.** Model allow and deny lists, input and output limits, deny patterns, card and API key detectors, a purpose requirement, and judged rules with a chat or Jev judge. Off until an admin turns it on.
- **Sign-in and admin API.** Setup code for the first admin, email codes, and Google, Microsoft, and Okta sign-in. Viewer, engineer, and admin roles. Per-user grants for engineers' own tokens.
- **Dashboard.** Setup wizard, overview, logs with an attempt trail, models and tiers, alerts, rules, keys, namespaces, users, tokens, and settings.
- **CLI and helpers.** The `gw` command (`login`, `token`, `models`, `tiers`, `usage import`). A TypeScript helper and a Python helper. Local agent usage import, kept apart from spend.
- **Deploy.** A Docker image and Compose file (gateway, Postgres 16, optional Mailpit). Files for Railway, Vercel, and Cloudflare Workers with D1. Guides for Docker, a plain VM, Railway, Vercel, Cloudflare, AWS, Google Cloud, Azure, and Fly. A jobs route for outside schedulers. Clean shutdown that waits up to 25 seconds.
- **Docs.** A README, user docs in `docs/`, `DECISIONS.md`, `SETUP_PROMPT.md`, `CONTRIBUTING.md`, and `SECURITY.md`.

### Known limits

- Prompt and answer text is not recorded. The per-namespace setting exists and has no effect yet.
- Caps count recorded spend only.
- No real provider, single sign-on provider, email sender, key service, or host has been run. See [docs/first-real-run.md](docs/first-real-run.md).
- See "Known gaps" in [DECISIONS.md](DECISIONS.md).
