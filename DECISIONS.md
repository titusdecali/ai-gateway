# Decisions

The original spec left many things open. This file records each choice that was made, the reason, and what it costs if the choice is wrong. Choices are grouped by area. The last section lists what was cut or reduced from the spec.

Where a choice has a limit that users must know, the user docs say it too, and the line here points to the page.

## Envelope and errors

1. **Kysely, not Drizzle.** One typed query layer, and one migration list for both databases. Cost: queries are written by hand.
2. **The native envelope rejects unknown fields.** A field in the wrong place (`stream`, `temperature`, `max_tokens`, `messages` at the top level) is refused with a hint that names the right place. Reason: a silent drop hides mistakes. Cost: native callers cannot send tools yet. The OpenAI-format endpoint can.
3. **Streaming on the native endpoint is `input.stream: true`.** The stream is in the OpenAI chunk format on both endpoints. Reason: one format for callers to read.
4. **On the OpenAI-format endpoint, `X-GW-Tier` wins and the body's `model` is ignored.** With no tier header, `model` is the pinned catalog id. Reason: SDKs always send some model name.
5. **Only 14 OpenAI fields reach the provider** (`top_p`, `tools`, `tool_choice`, `parallel_tool_calls`, `response_format`, `stop`, `seed`, `presence_penalty`, `frequency_penalty`, `logit_bias`, `logprobs`, `top_logprobs`, `user`, `reasoning_effort`). Others are dropped without an error. Reason: a caller could send provider routing fields (`models`, `provider`, `route`) and bypass the gateway's model choice. Cost: a field not on the list (for example `n`) needs a code change.
6. **A message must have a `content` key.** `null`, a string, or a list is valid.
7. **`purpose` is at most 500 characters. `request_id` is printable ASCII with no spaces, at most 200.** Control characters are refused, except tab, newline, and carriage return in `purpose`. Reason: Postgres text columns reject the NUL character, and the log row of a streamed call would be lost.
8. **A provider failure is a new code, `provider_error` (HTTP 502).** The provider's own error text goes to the log row, not to the caller. Reason: the spec says provider error text must not reach the caller. Other codes beyond the spec: `internal_error` (500), `not_found` (404), `rule_blocked` (403), `rate_limited` (429), and admin API codes.
9. **Every call writes one log row,** also when an unexpected error happens (`failed`, `internal_error`, HTTP 500 with no internal text). If the log write fails after the provider answered, the caller still gets the answer and the failure is printed to the console. Reason: the provider may already have billed. Cost: that call has no log row.
10. **A request body is limited to 10 MB.** Over the limit is HTTP 413 in the JSON error shape, and no log row, because no token was checked yet.
11. **Unknown paths return JSON** (`not_found`, HTTP 404).
12. **The request id is recorded after the scope and model checks pass,** so a rejected request does not use up its id. It is freed again when nothing can have been billed. It stays used when an attempt timed out, dropped, or got an unusable 200 answer, because the provider may have billed. Cost: the caller sends a new id to retry after those.
13. **Unusable provider answers are errors.** A 200 answer that is not JSON, has an `error` object, or has no choices is a `ProviderError`. An `error` value counts only when it is a non-null object or a non-empty string. Reason: `"error": false` with good output must not be cut.
14. **A stream the provider closes early with no error event is logged as `ok`.** The gateway cannot tell it from a short answer. For Anthropic, a stream that closes before `message_stop` is failed.
15. **Time limits:** 120 seconds for a whole answer, 60 seconds to the first byte of a stream, and 90 seconds between chunks. Reason: a stream cut at a fixed total would record zero usage.
16. **A timeout counts as a failure that falls back,** as the spec says.
17. **Mid-stream provider error events reach the caller as a fixed safe message,** not the provider's text.

## Vault and tokens

18. **Provider keys use envelope encryption.** Each key has its own data key, wrapped by the master key. Stored secrets carry a format version and are bound to their row id and provider, so a copied row does not decrypt elsewhere. Old rows still decrypt. Reason: the spec asks for envelope encryption, and binding stops row swapping.
19a. **Key-store calls have a 5 second limit, and unwrapped data keys are cached in memory** for 5 minutes (at most 500, keyed by the wrapped value and its row, dropped when a key row is retired, deleted, or rotated). Reason: a hung or slow key store must not hold every call, and every call must not make a key-store request. Cost: a key removed at the key store can still be used by a running gateway for up to 5 minutes.
19. **The master key can be a base64 value in `GW_MASTER_KEY`, `aws-kms:<arn>`, or `gcp-kms:<name>`.** `rotate-master-key` moves every secret to a new master key. Cost: AWS KMS needs static credentials in the environment. Role lookup on ECS or EC2 is not built. `rotate-master-key` cannot reach a D1 database.
20. **`last4` is empty for a secret shorter than 12 characters,** and an empty secret is refused. Reason: for a short secret, 4 characters reveal a third or more of it.
21. **Gateway tokens are stored as SHA-256 hashes only,** and shown once. Reason: the token is 32 random bytes, so a plain hash is enough and no slow hash is needed.
22. **`billing.*` in a token scope also allows the bare name `billing`.** Other patterns match exactly.
23. **Catalog model ids are `<provider>/<provider model id>`.**
24. **A draining provider key is used only when that provider has no active key,** and only until its drain time. A draining key with no drain time stays usable until an admin retires it. Reason: manual rotation with no timer. Cost: an old key can stay in use longer than the admin expected.
25. **A provider key that cannot be decrypted skips that model.** The call goes to the next candidate, and the attempt is logged. Reason: one bad key must not take down a tier that has other providers. Cost: a broken key is noticed only in the log and the console.
26. **A gateway token works only while the user behind it is on:** the person for a human token, the owner for an agent token. Found in the security review. Cost: turning a user off stops their agents too.
27. **An engineer's own tokens are limited by a grant** an admin sets: namespaces, tiers, and a longest lifetime. A grant has no spend cap of its own.
28. **Token creation refuses bad input:** an expiry in the past, a negative or non-finite cap, an empty label, control characters in an agent name, and bad scope patterns.

## Catalog and tiers

29. **The catalog syncs every 6 hours, and an admin can run it by hand.** New models are `pending` until an admin approves them or auto-approve is on for the provider.
30. **A model with no price is never routed.** Reason: a made-up price would corrupt `cheapest` and every cost number.
31. **OpenAI, Anthropic, and Google list no prices.** Their models get a price from OpenRouter's public list when the id matches exactly. Otherwise the model waits for an admin price. Cost: models without a match need hand work.
32. **ZenMux prices come in tiers by prompt size. The catalog stores the lowest tier only.** Cost: a prompt over the tier limit is logged at a cost that is too low.
33. **Bad prices are refused.** Negative or non-finite prices and router models such as `openrouter/auto` (listed at `-1`) never become routable. A price of 0 and 0 makes a model free.
34. **The score feed is off by default.** When on, quality comes from OpenRouter's benchmarks endpoint (Artificial Analysis numbers). Reason: that source's terms restrict use for "model/provider selection guidance", so each admin decides. No such data ships in the repo. Cost: with the feed off, every score is an estimate from price.
35. **Speed has no feed.** It is an estimate from price, or an admin value. Reason: OpenRouter's speed numbers need one request per model, and their rate limit is not documented. Cost: `fast-cheap` and `fast-smart` rest on estimates until an admin edits speeds.
36. **Quality and speed each have their own source column** (`estimated`, `feed`, `admin`), and the source is shown with every score. A sync never overwrites an admin price or score. A score feed that returns zero scores counts as a failed fetch.
37. **An admin can set a model to `active` or `pending` only.** `retired` belongs to the sync. Reason: the sync would undo an admin retire for a model the provider still lists. Cost: no separate "blocked" label.
38. **Tier settings match a namespace by its exact name, then the global row `*`.** No prefix patterns. Reason: one lookup, no ordering rules to explain. Cost: ten namespaces need ten rows or the global one.
39. **A tier setting has a pinned model and at most two fallbacks.** The pinned and fallback models are used as set, without a check against thresholds. Fallback on `free` must be free models.
40. **The tier thresholds** (speed 70; speed 60 and quality 75) come from the spec and an admin can change them.
41. **`/v1/models` for a token limited to tiers is built from the global tier settings only.** Cost: when a namespace has its own tier row, the list can differ from what routing does.
42. **`/v1/tiers` and `/v1/run` check "is the namespace registered" before "may this token use it",** so a token can learn which namespaces exist. Known gap.

## Routing and fallback

43. **A call tries at most three models** (the pick and two fallbacks), as the spec says.
44. **Fallback happens before the first byte only.** After a stream starts, a failure ends it with an error event.
45. **A failed attempt that may have been billed is marked in the log** (`mayHaveBilled`). Its cost is not added to `cost_usd`, because the gateway does not know it. Cost: spend is undercounted by these amounts.
46. **A request an adapter cannot translate moves on to the next model.** Nothing is sent and nothing is billed. If no candidate can serve it, the caller gets `provider_error`.
47. **Anthropic gets a native Messages adapter that supports text only.** Reason: Anthropic's own docs say its OpenAI-compatible endpoint is not for production and reports no cached tokens. Cost: tools, images, and `response_format` on Claude models go through OpenRouter or ZenMux. `temperature` is never sent to Anthropic, because API version `2026-10-21` returns 400 for it. It uses the `x-api-key` header, which is to be checked with a real key.
48. **Anthropic finish reasons:** `refusal` becomes `content_filter`, and `model_context_window_exceeded` becomes `length`.
49. **OpenRouter's reported cost is used as is, except for bring-your-own-key calls,** where cost is `usage.cost` plus `cost_details.upstream_inference_cost`. This is a reading of two sentences of documentation. To be checked with a real call.
50. **Output limit field:** `max_completion_tokens` for OpenRouter, OpenAI, and ZenMux. `max_tokens` for Google, whose documentation does not say. To be checked with a real key.
51. **The provider key is removed from stored provider error text,** also when the key is cut off at the end of the text.

## Budgets and alerts

52. **Email credentials and the sender address come from environment variables.** The sender is picked in this order: Resend, Postmark, SMTP, SES (`SES_REGION` with AWS keys). Reason: the spec lists email credentials as environment values, and it keeps secrets out of the database. Cost: changing the provider needs a restart.
53. **Windows are calendar windows in UTC** (hour, day, month). Reason: "until the window resets" needs a fixed reset time. Cost: a business far from UTC sees the day reset at an odd hour.
54. **A cap counts recorded spend only.** Calls still running are not counted. Reason: counting them needs a reservation system. Unknown spend (failed attempts that may have been billed, streams that failed or were left) is not counted. See [docs/budgets-and-alerts.md](docs/budgets-and-alerts.md).
55. **A rule with scope value `*` is checked once per value,** each with its own cooldown. For namespaces `*` uses the exact name, so a child's spend is not counted twice. A value such as `billing` is a prefix.
56. **An owner scope covers the owner's agents and the owner's own calls.**
57. **A cap rule with a threshold of 0 or less, or no scope value, is skipped.** Bad data must not block every call.
58. **Token caps use the same code as cap rules.**
59. **When caps leave no model, the error names the cap that removed the call's first choice** and its reset time. It never states an amount. `budget_exceeded` comes before `model_not_allowed`.
60. **One breach email per rule and window,** one hour apart for the same rule and scope, a recovery email when it clears, at most 10 single emails per run for a `*` rule and then one summary. Reason: the first build sent an email every hour for the rest of the window, about 700 a month for one monthly rule. A failed breach email is tried again on every run.
61. **Alert state changes are conditional writes,** so two processes send one email, not two. If a process stops between the write and the send, a recovery email can be lost.
62. **Sender errors are stored as an HTTP status or an error name only.** The provider's body can repeat a credential.
63. **Alert checks run every 5 minutes, catalog sync every 6 hours, cleanup once a day.** Each job skips itself unless it is due and takes a lock for up to 10 minutes.
64. **Unusual usage compares the last hour with the same hour of the week over up to 4 weeks, and needs at least two weeks of history.** The spec said 7 days. Reason: a spread from one value means nothing. Cost: a new namespace gets no unusual-usage alert for about two weeks. With flat history, any rise over the floor alerts.
65. **Log retention is 400 days by default and cannot go under 32 days.** A month cap needs the whole month, and unusual usage needs four weeks.
66. **Discovery lists capped models.** Calls are routed past them.

## Rule block

67. **The rule block is off until an admin turns it on.** Rules run in position order. The first rule that blocks names the error. A fixed rule that blocks stops the check before the judge is asked.
68. **Rules check the request only, not the model's answer.** They read message text only (not tools, images, files, `purpose`, or `metadata`).
69. **Input size is estimated as characters divided by 4.** Reason: exact counts need each provider's tokenizer.
70. **A deny pattern is a JavaScript regular expression of at most 500 characters,** run on the first and last 200,000 characters of the prompt. Reason: JavaScript cannot stop a slow expression. Cost: a badly written pattern slows calls in its scope. The test box shows the time.
71. **The default judge is a chat model returning JSON, not Jev.** Reason: Jev's endpoint is marked alpha on OpenRouter and has no default model list. Jev stays an adapter an admin can pick. Cost: the chat judge costs more per check.
72. **The judge is never chosen for the admin.** With no judge model set at all, judged rules are skipped and the call is flagged `judge_not_configured`. A judge model that is set but cannot be used (retired, no usable key, unreadable key, or capped by a provider or model cap) is a judge failure, and the admin's "on failure" setting decides. Reason: a block rule must not stop blocking the day a judge key is retired. The request_id is reserved before the first judge call and freed when the rule block rejects the call, so a repeated id never pays for a judge. Reason: the gateway must not spend money on a model nobody picked.
73. **An unsure judge answer never blocks a call.** A judge failure follows an admin setting: flag (default) or block. A missing judge answer counts as unsure.
74. **Model rules change the candidate list.** A call is blocked only when no model is left. A caller who sets no output limit gets the lowest limit in scope.
75. **Namespaces under `gateway` are reserved.** A caller who names one gets `namespace_not_registered`. Judge calls are logged under `gateway.rules` and count toward spend.
76. **A rule whose stored settings cannot be read does not match.** A broken row must not block calls.
77. **The log row of a blocked or flagged call stores the rule id, kind, action, and the judge's number.** Never the matched text, the pattern, or the rule text. The caller's error names the rule by its name only.
78. **The rule block has had no independent review.** A second reader should go through `src/rules/` before the rule block is relied on. No judge model was called in a real run.

## Sign-in and the admin API

79. **The first admin is made with a setup code** that the server prints to its log while no user exists. It is stored as a hash, valid 24 hours, dead after 10 wrong tries, and replaced at restart. Reason: without it, whoever reaches a new gateway first becomes admin. Cost: the installer reads the server log once.
80. **Sign-in is a one-time email code, plus Google, Microsoft, or Okta when set up.** With no email sender set up, the code is printed to the server log. Cost: anyone who can read that log can sign in as any user. The docs say to set up email or single sign-on first. See [docs/security.md](docs/security.md).
81. **Single sign-on lets in only users an admin has added,** matched by verified email. Reason: a business's identity provider holds people who should not see spend data. Microsoft needs the optional claim `xms_edov`, or the email is not trusted.
82. **The ID token's signature is not checked.** It comes straight from the provider's token endpoint over TLS, which OIDC allows. Issuer, audience, authorized party, expiry, and nonce are checked.
83. **A single sign-on must finish in the browser that started it,** tied by a cookie.
84. **Sessions last 12 hours and are not extended.** The cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` when `PUBLIC_URL` is https. Turning a user off or changing their role ends their sessions.
85. **Writes need the header `x-gw-csrf: 1`** and, in a browser, the gateway's own origin. A session sent in the `Authorization` header (CLI) skips that check.
86. **Roles:** viewer reads spend and logs for every namespace; engineer also manages their own tokens and reads models; admin does everything.
87. **Dashboard call counts match alert and cap counts:** a call is a row with status ok, failed, or aborted. Rejected rows are shown apart. Rule-check spend is in the totals and shown as its own line.
88. **Text logging per namespace is a setting only.** Prompt and answer text is never recorded. See "Cut or reduced" below.
89. **CSV export is capped at 100,000 rows** per request and streams.
90. **The sign-in library Arctic 3.7.0 is marked unsupported by its author.** It is small and works. Replace it with direct OIDC calls when convenient.

## Dashboard

91. **Design:** the first style was "achromatic ledger". The owner then picked a dark "data terminal" style: dark by default, figures in a monospace font, one blue accent, and a thin accent line for the selected item. A light theme is kept. The product's own element is the attempt trail, the chain of models a call tried.
    - **Namespace charts use eight colours, one per colour family** (blue, gold, purple, green, pink, ink, orange, brown), so two namespaces are never two shades of one colour. Namespaces beyond the top eight are added up.
    - **Korean uses the English sentence as the key.** A missed sentence shows in English and is never blank. No i18n library. Log values and the gateway's error messages stay in English.
    - **Written reports are off by default,** because each one costs money and sends numbers and names to a provider. They send no prompt text. The answer is shown as plain text blocks, never as HTML.
    - **The Overview page reads new numbers every 15 seconds,** by asking again, not over a held-open connection. That works on every host, including the ones that stop the process between calls.
    - **Provider logos come from Simple Icons 15.22.0 (CC0).** A provider with no logo shows its first letter.
92. **No UI kit and no chart library.** Vue 3 and SVG charts. The Geist font is bundled, so the page loads nothing from another site.
93. **Filters live in the URL,** with the same names the reports API and alert emails use. An alert email links to the Logs page filtered to its window and scope.
94. **The dashboard package uses TypeScript 6,** because `vue-tsc` needs a compiler API that TypeScript 7 lacks. The other packages use TypeScript 7.
95. **Demo data** (`dev-seed.ts --demo`) is a made-up freight company, for looking at screens. It is refused outside a local SQLite dev database.

## CLI and helpers

96a. **The terminal sign-in link carries no code.** The person types the code from their terminal into the page, which shows how long ago the request was made. Lookups are limited to 10 wrong tries per user per 10 minutes. Reason: a link sent by an attacker must not be approvable by a click. Cost: the person types 8 characters. The tool also refuses `http://` for remote hosts (`--insecure-http` overrides) and opens the browser without a shell, only on the gateway's own origin.
96. **`gw login` is a device-style flow.** The terminal shows a code, the person approves it in the dashboard, and the terminal gets its own 12-hour session. Reason: it works over SSH and in containers, with no open port. Cost: one extra click.
97. **`gw token` makes a short-lived token inside the engineer's grant** through `POST /admin/api/tokens/mine`.
98. **`gw usage import` runs ccusage at a pinned version** through `bunx`, `pnpm dlx`, or `npx`. Reason: ccusage reads each tool's local log format and changes often. Its JSON is read tolerantly (three shapes). A row missing a field is skipped and counted, never guessed. To be checked on a real machine.
99. **Imports are idempotent.** A row is identified by user, day, tool, and model, and the same day again replaces it.
100. **Local usage is stored and shown apart,** and never counted in spend totals, caps, or alerts. Reason: a machine reports it, and the gateway does not measure it.
101a. **Request ids and redirects in the helpers.** The TypeScript helper keeps one request id for a call across the OpenAI package's own retries. The Python helper refuses redirects. Reason: a retry must not run a billed call twice, and a redirect must not carry the token to another host.
101. **The helpers have no dependencies.** TypeScript: `fetch` only. Python: the standard library only, Python 3.10 or newer, `openai` an optional extra.
102. **The CLI keeps its session in a file with mode 0600** in the user's config directory, and never prints a session.

## Deploy and hosts

103. **The Docker image runs a bundle, not `tsx`,** as a non-root user, with `better-sqlite3` installed beside it. Ports in the compose file are bound to `127.0.0.1`. Reason: safe by default. Cost: outside access needs a reverse proxy.
104. **`/healthz` checks the database** with one query and a 3-second limit, and answers 503 when it fails.
105. **Shutdown waits up to 25 seconds** for open calls and deferred log writes, then closes the database and exits 0.
106. **Migrations take a lock on Postgres** (`pg_advisory_xact_lock`), so servers that start together run each one once.
106a. **Entries that start often (Vercel, Workers) leave a live setup code alone.** Reason: the owner reads the code from the log and must be able to use it. A restart of the long-running server still makes a new one.
107. **Every always-on server runs its own job timer.** Database locks stop double runs. An outside scheduler is needed only on hosts that sleep (Vercel, Cloud Run, Workers), through `POST /internal/jobs` with `CRON_SECRET`, or the Worker's scheduled handler.
108. **`?pgbouncer=true` on `DATABASE_URL`** turns prepared statements off, for a database behind a transaction-mode pooler.
109. **Vercel runs the gateway as a Node function** through `@hono/node-server`'s request listener (`hono/vercel` is deprecated). Each copy opens at most 3 database connections. Vercel Cron sends GET, so the jobs route accepts GET and POST.
110. **Cloudflare is a Worker with D1 and static assets.** D1 has no interactive transactions, so migrations run as batches. SMTP is not available on Workers. The repo carries its own small D1 dialect. Cost: on D1, the Overview's per-owner table can pass 100 bound values with about 90 owners, and catalog sync does one update per changed model.
111. **Package versions less than 7 days old are refused** by `minimumReleaseAge` in `pnpm-workspace.yaml`, with no exclusions. Reason: it stops freshly published malicious releases. Cost: slightly older packages.
112a. **A one-click Cloudflare deploy asks for nothing.** With no `GW_MASTER_KEY`, the Worker makes a master key on its first start and keeps it in D1 (`instance` table). Reason: a non-technical owner cannot run `openssl`. Cost: the key sits next to the data it protects, so a leaked D1 export exposes provider keys. On Cloudflare, anyone who can read D1 can usually also read Worker secrets. A set `GW_MASTER_KEY` or KMS key is always used instead, and nothing is stored.
112b. **For one hour after the first start, the first visitor claims the gateway with no code.** Reason: the person who deploys opens the dashboard right away; finding a code in a log is the hardest step for a non-technical owner. Cost: a stranger who finds the address in that hour could claim it first. After the hour, the setup code from the log is needed, as before.
112c. **Email and password sign-in.** PBKDF2-SHA256, 100,000 iterations (the Workers limit), 16-byte salt, at least 10 characters. Wrong passwords count with wrong sign-in codes (5 per email per 10 minutes). Reason: without an email provider, a sign-in code goes to the server log, which a non-technical owner cannot use. Email codes and sign-in providers still work.
112. **The dev fake provider** (`GW_DEV_FAKE_PROVIDER=1`) and its seed script refuse to run without a local SQLite database. Reason: they write a fake key and tokens. Cost: it is one environment variable that is not a per-host value.
113. **Every check in this release used a local fake provider** (the setup wizard's test call, the compose run, the alert email through Mailpit). The checks that need real keys are in [docs/first-real-run.md](docs/first-real-run.md).

## Cut or reduced from the spec

- **Prompt and response text logging**: the per-namespace switch and retention value exist, and nothing is recorded yet.
- **Anthropic direct** supports text only. Tools and images on Claude models go through OpenRouter or ZenMux.
- **Speed scores** have no public feed. They are estimates from price, or admin values.
- **The quality feed** is off by default because of the source's terms of use.
- **Unusual-usage alerts** start after two weeks of a key's own history, not seven days.
- **Prices for OpenAI, Anthropic, and Google** come from OpenRouter's public list when the id matches, or an admin sets them.
- **Budget caps** count recorded spend only. Calls in flight and unknown spend are not counted.
- **Single sign-on by Microsoft** needs one named tenant, and an optional claim in the app.
- **AWS KMS** needs static credentials. Role lookup on ECS or EC2 is not built.
- **Cloudflare:** no SMTP. `rotate-master-key` does not reach D1.
- **Setup wizard, host guides, and end checks** were run with a local fake provider, not a real model. No real provider, single sign-on, email sender, key service, or host deploy has been run. See [docs/first-real-run.md](docs/first-real-run.md).
- **The rule block** has no independent review. The judge was tested with recorded shapes only.
- **The dashboard, the CLI, the helpers, and the deploy files** have no independent code review yet.

## Known gaps

- Per-IP rate limits do not exist. Limits are per email or global.
- Anyone can lock a user's email sign-in for 10 minutes with five wrong codes.
- One-time codes are stored as plain SHA-256 hashes.
- A viewer sees people who own no agents as ids, not names.
- The Vercel build, its rewrite rule, and its cron call were not tried on Vercel.
