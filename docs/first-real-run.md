# First real run: checks that need a real key or account

Everything in this release was tested with fake providers, recorded answer shapes, and local stand-ins. These checks need a real key or a real account, so nobody has run them. Do them once, before you rely on the gateway. Each item says what to do, the exact command or screen, and what a pass looks like.

This page is for the owner of the installation. Type every key into the dashboard or your host's secret store yourself. Do not paste a key into a chat, a shared file, or a command that goes into shell history.

Examples use `https://gateway.example.com` and a token `gw_...`. Replace them. Make a test namespace first (for example `dev.test`) and a token for it with a low `dailyCapUsd`, such as 1. See [configuration.md](configuration.md).

Keep a short record of each check: the date, what you ran, and the result. If a check fails, the "If it fails" line says what to change. Most fixes are one line in `packages/gateway/src/providers/index.ts`.

## 1. One real call per provider

Do this for each provider you will use: OpenRouter, OpenAI, Anthropic, Google, ZenMux.

1. Add the key on the **Keys** page (or `POST /admin/api/keys`). Type the key into the page.
2. Run the sync: **Models, Sync now**, or

   ```
   curl -X POST https://gateway.example.com/admin/api/sync -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" -d '{}'
   ```

   Pass: the provider shows `"ok":true` and `added` is more than 0. Fail: `"ok":false` with an `error`. A wrong key shows `HTTP 401`.
3. On the **Models** page, set one cheap model of that provider to `active`. A model with no price stays `pending` until you set a price. See [tiers-and-catalog.md](tiers-and-catalog.md).
4. Call that model by name:

   ```
   curl https://gateway.example.com/v1/run -H "Authorization: Bearer gw_..." -H "Content-Type: application/json" \
     -d '{"envelope_version":"1","namespace":"dev.test","model":"openai/<model id>","request_id":"'"$(uuidgen)"'","input":{"messages":[{"role":"user","content":"Say hi in three words."}],"max_output_tokens":20}}'
   ```

   Pass: status 200, `output.text` has words, `usage.input_tokens` and `usage.output_tokens` are above 0, and `usage.cost_usd` is above 0.
5. Call it again with `"input":{"messages":[...],"stream":true}` and `curl -N`. Pass: `data:` lines arrive one after another, then a line with `usage`, then `data: [DONE]`. This is also the check of each provider's real stream shape, and of ZenMux's streamed usage.
6. On the **Calls** page, open the row. Pass: status `ok`, the right provider and model, token counts, and a cost.

**Done for OpenRouter (2026-12-11), free models only.** `scripts/real-run.mjs` runs steps 1 to 6 against a local gateway: the model list updated (448 models), a plain call and a streamed call to the free tier were answered, both log rows show token counts with `cost_source` `provider_reported`, and the key never appeared in the gateway log. A paid model's cost above 0 is still to be checked. Run it with your own key: `OPENROUTER_API_KEY=... node scripts/real-run.mjs`.

If it fails: read `error.message` and `error.fix`. A `provider_error` hides the provider's own text. Open the log row's attempts to read it (viewers and up can). Compare the cost with the provider's own usage page.

## 2. OpenRouter bring-your-own-key cost

Check: for a call that uses your own provider key inside OpenRouter, the gateway adds OpenRouter's fee and the provider's own charge (`usage.cost` plus `cost_details.upstream_inference_cost`). This is a reading of two sentences in OpenRouter's documentation.

1. In OpenRouter, add your own key for one provider (Settings, Integrations) and allow its use.
2. Call a model of that provider through the gateway, as in check 1.
3. Compare `usage.cost_usd` in the answer with the amount on OpenRouter's Activity page for that call, plus the amount on the provider's own usage page.

Pass: the gateway's cost equals the two amounts added together, within a rounding difference.
If it fails: if the gateway shows only OpenRouter's fee, the upstream field is missing or named differently. Cost is then too low for those calls. Open `packages/gateway/src/cost.ts` (`openRouterCost`) and fix the field name.

## 3. Google's output limit field

Check: Google's OpenAI-format endpoint accepts `max_tokens` (the gateway sends this name for Google). Its documentation does not say.

1. Add a Google key, sync, and set a model to `active`.
2. Call it with a small limit:

   ```
   curl https://gateway.example.com/v1/run -H "Authorization: Bearer gw_..." -H "Content-Type: application/json" \
     -d '{"envelope_version":"1","namespace":"dev.test","model":"google/<model id>","request_id":"'"$(uuidgen)"'","input":{"messages":[{"role":"user","content":"Count from 1 to 50."}],"max_output_tokens":5}}'
   ```

Pass: status 200, and `output.finish_reason` is `length`, and `usage.output_tokens` is close to 5.
If it fails: status 400 that names the field means the name is wrong. If the answer is long, the field was ignored. In `packages/gateway/src/providers/index.ts`, change `maxTokensField` for `google` to `'max_completion_tokens'`, rebuild, and repeat.

## 4. Anthropic's header and version

Check: the Anthropic adapter sends the header `x-api-key` and `anthropic-version: 2026-10-21`, and never sends `temperature`. These come from documentation.

1. Add an Anthropic key, sync, and set one Claude model to `active` (it needs a price. Anthropic lists none, so the sync uses OpenRouter's public list when the id matches. Otherwise set the price by hand).
2. Call it:

   ```
   curl https://gateway.example.com/v1/run -H "Authorization: Bearer gw_..." -H "Content-Type: application/json" \
     -d '{"envelope_version":"1","namespace":"dev.test","model":"anthropic/<model id>","request_id":"'"$(uuidgen)"'","input":{"messages":[{"role":"user","content":"Say hi."}],"max_output_tokens":20}}'
   ```

Pass: status 200 with text. Also run it with `"stream":true` and check the stream ends cleanly: the log row must say `ok`, not `failed`.
If it fails: 401 means the header. The adapter's file `packages/gateway/src/providers/anthropic.ts` has a comment where to try `Authorization: Bearer`. 400 about the version means `API_VERSION` in that file needs a current value from Anthropic's documentation. A stream logged as `failed` means the stream did not end with `message_stop`.

## 5. Each judge adapter

Judged rules call a model, so they cost money. Do this on the test namespace, with action `flag`.

1. Pick a cheap chat model for the judge: **Rules, Judge**, adapter `chat`, model `openrouter/<model id>`. Or:

   ```
   curl -X PUT https://gateway.example.com/admin/api/rules/judge -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" \
     -d '{"adapter":"chat","model":"openrouter/<model id>","secondModel":null,"low":0.35,"high":0.65,"timeoutMs":2000,"onFailure":"flag"}'
   ```

2. Add a rule: kind `judged`, scope `dev`, action `flag`, `settings` `{"rule":"Does the text ask for legal advice?"}`.
3. Test it:

   ```
   curl -X POST https://gateway.example.com/admin/api/rules/test -H "Authorization: Bearer gws_..." -H "Content-Type: application/json" \
     -d '{"namespace":"dev.test","model":"openrouter/<model id>","purpose":null,"maxOutputTokens":null,"messages":[{"role":"user","content":"Can I sue my landlord for a broken heater?"}]}'
   ```

   Pass: `hits` holds one entry with `kind: "judged"` and a `p_yes` above 0.65. Send a prompt that has nothing to do with law: `hits` is empty.
4. Repeat with adapter `jev`. First check that Jev's endpoint (`https://openrouter.ai/api/v1/systemone`) still answers and that its answer shape matches `packages/gateway/src/rules/judge/jev.ts`. OpenRouter's documentation marks it alpha.

If it fails: a hit has `kind: "judge"` and a note that starts with `judge_failed`, or the test takes longer than the timeout. Raise `timeoutMs`, or pick another model. A model that cannot do `response_format` cannot be the chat judge.

Also check the cost: the judge's calls appear in the logs under the namespace `gateway.rules`.

## 6. `ccusage` on a real machine

Check: `gw usage import` reads real ccusage output. The docs of ccusage show three JSON shapes, and the importer accepts all three.

1. On a laptop where you use Claude Code or Codex, install the CLI: [cli.md](cli.md). Sign in: `gw login --url https://gateway.example.com`.
2. Run a dry run:

   ```
   gw usage import --dry-run
   ```

   Pass: `Found N days, M rows, $X reported cost, 0 skipped`. N and M are above 0.
3. Run it for real, then run it again:

   ```
   gw usage import
   gw usage import
   ```

   Pass: the first says `The gateway stored M, replaced 0`. The second says `stored M, replaced M`.
4. Read it back:

   ```
   curl "https://gateway.example.com/admin/api/usage/local" -H "Authorization: Bearer gws_..."
   ```

If it fails: if rows are skipped, the shape differs. Save the output with `ccusage claude daily --json --breakdown > file.json` and read the field names against `packages/cli/src/ccusage.ts`. Remove prompts or paths before you share the file.

## 7. Single sign-on

Do each provider you will offer.

1. In the provider's console make an OpenID Connect web application with the redirect address `<PUBLIC_URL>/admin/api/signin/oidc/<google|microsoft|okta>/callback`.
2. Set the variables in the host's secret store and restart. See [sign-in.md](sign-in.md).
3. Add yourself as a user first (same email address as at the provider).
4. Open `/admin` and click the provider's button.

Pass: you land on the dashboard, signed in with your role.
If it fails: you return to `/admin?signin_error=<code>`. `not_invited`: add the user. `email_not_verified`: the provider does not report the email as verified. For **Microsoft**, add the optional claim `xms_edov` and `email` to the Entra app's ID token. Without it, the email is not trusted and sign-in is refused. `state_invalid`: finish in the same browser that started it, within 10 minutes. `provider_error`: check the client id and secret, and the redirect address.
Also check that an address that is not a user is refused, and that a user who is turned off cannot sign in.

## 8. A real email sender

1. Set `EMAIL_FROM` and one sender (`RESEND_API_KEY`, `POSTMARK_SERVER_TOKEN`, `SMTP_URL`, or `SES_REGION` with AWS keys) in the host's secret store. Restart. The address in `EMAIL_FROM` must be one the sender allows.
2. Request a sign-in code for a user: `POST /admin/api/signin/email` with `{"email":"you@example.com"}`. Pass: the email arrives, and the server log does not print the code.
3. Make a test alert rule that breaches at once (see [budgets-and-alerts.md](budgets-and-alerts.md)): `"kind":"alert"`, `"scopeType":"all"`, `"metric":"calls"`, `"window":"hour"`, `"threshold":1`, with your address as recipient. Make two calls. Wait up to 5 minutes. Pass: one breach email, and a second breach inside the hour sends none. `GET /admin/api/alert-events` shows `"emailed":true`. Delete the rule.

If it fails: the event's `emailError` holds an HTTP status or an error name. SES in a sandbox only sends to verified addresses. Check the sender's own logs.

## 9. Master key from AWS KMS or Google Cloud KMS

Skip this if you use `GW_MASTER_KEY` as a base64 value.

1. Make a symmetric key in the key service, and a user or service account that can encrypt and decrypt with it only.
2. On a fresh database, set `GW_MASTER_KEY` to `aws-kms:<key ARN>` (with `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`) or `gcp-kms:<key resource name>` (with `GCP_SERVICE_ACCOUNT_JSON`). Start the gateway.
3. Add a provider key, then make a call as in check 1. Pass: the call works. The key service's audit log shows `Encrypt` and `Decrypt` calls.
4. Restart the gateway. Pass: the call still works (the stored key can be read after a restart).
5. Rotation: make a second key and run the rotate command from [configuration.md](configuration.md) with the old and new values. Pass: it prints "Done", and a call works with the new `GW_MASTER_KEY`.

Role lookup on ECS or EC2 is not built. AWS KMS needs static credentials in the environment. If it fails with an access error, check the key policy and the credentials.

## 10. Each host

For every host you deploy to, follow its page in [hosts/](hosts/) and then do this:

1. `curl https://<your address>/healthz` prints `{"ok":true}`. Stop the database. Pass: it prints `{"ok":false}` with status 503. Start the database again.
2. Find the setup code in the host's log. Open `/admin`, make the admin, and make one logged call.
3. Check how the host runs jobs. The page for the host says which. For a host that needs an outside scheduler, run the jobs by hand:

   ```
   curl -H "Authorization: Bearer $CRON_SECRET" https://<your address>/internal/jobs
   ```

   Pass: `{"results":{...}}`. A wrong secret gives 401. With `CRON_SECRET` unset, the route is 404.
4. Stop the deploy while a streaming call runs. Pass: the call finishes first, within 25 seconds.

Host-specific parts that have not been tried anywhere:

| Host | What to check |
|---|---|
| Vercel | The build runs. A request to `/admin` and to `/v1/run` reaches the function with the right path (the rewrite). The cron entry calls `/internal/jobs` and gets 200. Function time limit is enough for a long answer. |
| Railway | `deploy/railway.json` is accepted, including `drainingSeconds`. The health check passes. |
| Cloudflare | `wrangler deploy` works, the D1 migrations apply, the scheduled handler runs jobs, and a call is logged. SMTP does not work there. Use Resend, Postmark, or SES. **Checked 2026-12-11 on a test Worker:** deploy works with no secret set (the Worker made its own master key), all 7 migrations applied, the cron ran all four jobs. A logged call on Workers is still to be checked. The Deploy to Cloudflare button's own GitHub step failed with a Cloudflare error, so the button is not yet proven end to end. |
| AWS, Google Cloud, Azure, Fly | Every command on the page runs as written. Fix the page where it does not. |

## 11. Smaller checks

- **A real streamed answer from each provider** passes unchanged. Look for lines that are not `data:` lines, and for `data:` lines that are not JSON. They pass to the caller as they are. Decide whether to drop any.
- **A provider key that is wrong** gives a clear `provider_error`, not a hang. Add a wrong key, make a call, and read the log row's attempt.
- **Caps with real spend:** make a token with `dailyCapUsd` of 0.01, call until it stops with `budget_exceeded`, and compare the gateway's recorded spend with the provider's invoice. They differ for streams that failed or were left (see [budgets-and-alerts.md](budgets-and-alerts.md)).

When every check you need passes, write the date and the results in your own records. Changes you make to fix a check (such as a field name) are code changes. Make them in a branch, run the tests, and rebuild the image.
