# Run the gateway on Cloudflare Workers with D1

## One click

1. Click **Deploy to Cloudflare** in the README.
2. On Cloudflare's page, keep the suggested settings and click **Deploy**. Nothing needs to be typed.
3. When Cloudflare says the Worker is live, click **Visit**. The dashboard opens.
4. Fill in your name, your email and a password. **Suggest a strong password** makes one; save it in your password manager. You are now the owner.

Do step 4 within an hour of deploying. For one hour after its first start, the first person who opens the dashboard becomes the owner. After that hour, the dashboard asks for the setup code printed in the Worker's log (Workers > your Worker > Logs).

The gateway makes its own master key on its first start and keeps it in the D1 database. To keep the master key apart from the data, set your own before the first start, as in step 4 of "Steps by hand".

---

Use this when you want no server to look after. The gateway runs as a Cloudflare Worker. Its data lives in a D1 database (Cloudflare's SQLite). The dashboard is served from the Worker's static files. A cron trigger runs the background jobs.

Read "Limits" before you choose this. If you are unsure, [docker.md](docker.md) is the simplest path.

## What you need

- A Cloudflare account. The free plan is enough to try it. See the limits below before you rely on it.
- Node 22 or newer and pnpm. Check with `node --version` and `pnpm --version`.
- The repository on your machine, with its packages installed:

  ```
  pnpm install
  ```

- A way to send email, if you want alert emails: a Resend, Postmark, or Amazon SES account. Workers cannot send SMTP. See "Email" below.

You do not need to install Wrangler. The commands below run it with `npx`.

## Steps by hand

All commands run from the repository root, where `wrangler.jsonc` is.

1. Build the dashboard once. Run this from the repository root.

   ```
   pnpm --filter @ai-gateway/dashboard build
   ```

   Expected: a folder `packages/dashboard/dist` with `index.html` and an `assets` folder.

2. Sign in to Cloudflare. This opens a browser.

   ```
   npx wrangler@4 login
   ```

3. Make the database.

   ```
   npx wrangler@4 d1 create ai-gateway
   ```

   Expected: the command prints a block that has a `database_id` line. Copy the value, and put it in `wrangler.jsonc` in place of `00000000-0000-0000-0000-000000000000`.

   You do not make tables. The Worker creates them on its first request.

4. Optional: make your own master key and store it as a Worker secret. The master key protects the provider keys you add later. Without this step, the gateway makes one on its first start and keeps it in D1, next to the data it protects.

   ```
   openssl rand -base64 32
   npx wrangler@4 secret put GW_MASTER_KEY
   ```

   The first command prints the key. Copy it into a password manager now. Paste it when the second command asks for the value. Without this key, the provider keys you store cannot be read again.

   Instead of a key held in the Worker, you can use a key held by AWS KMS or Google Cloud KMS. Set `GW_MASTER_KEY` to `aws-kms:<key ARN>` or `gcp-kms:<key resource name>`. You then also set the credentials as secrets: `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, or `GCP_SERVICE_ACCOUNT_JSON`.

5. Optional: set the public address. The gateway saves the address you open it at by itself, and the Settings page can change it, so most people skip this step. This is the address people will type. If you do not know it yet, deploy once with the step 7 command, read the `workers.dev` address it prints, then come back. In `wrangler.jsonc`, remove the `//` in front of `"PUBLIC_URL"` and put your address there. Sign-in links and alert emails use it.

6. Optional: set up email. See "Email" below.

7. Deploy.

   ```
   npx wrangler@4 deploy
   ```

   Expected: the last lines show the address of the Worker, such as `https://ai-gateway.<your-subdomain>.workers.dev`, and a line for the schedule `* * * * *`.

## Email

Workers cannot open SMTP connections. If `SMTP_URL` is set, the Worker ignores it and writes a warning to its log. Use one of these:

The easier way is the Settings page: pick Resend or Postmark, paste the key and the From address, and press "Save and send a test email". The commands below set it on the server instead.

Cloudflare's own email needs no key. Set up the From domain under Email Service > Email Sending in the Cloudflare dashboard (or run `npx wrangler@4 email sending enable example.com`). Then add the binding and the From address to `wrangler.jsonc` and deploy:

```jsonc
"send_email": [{ "name": "EMAIL" }],
"vars": { "EMAIL_FROM": "AI Gateway <noreply@example.com>" }
```

To any address, this needs the Workers Paid plan. On the free plan it sends only to addresses verified in your Cloudflare account. A provider key below wins over the binding.


- Resend: `npx wrangler@4 secret put RESEND_API_KEY`
- Postmark: `npx wrangler@4 secret put POSTMARK_SERVER_TOKEN`
- Amazon SES: set `SES_REGION` in `vars`, and put `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` as secrets.

Also set `EMAIL_FROM` in `vars`, for example `AI Gateway <alerts@example.com>`. The sending domain must be verified with your email provider.

Without any of these, the gateway still works. Alerts are recorded in the dashboard and no email is sent. Sign-in codes are written to the Worker log.

## Where secrets go

Only in Worker secrets (`wrangler secret put`). `wrangler.jsonc` holds settings that are not secret. Do not put a key in it, because you will commit that file.

## How jobs run

The cron trigger in `wrangler.jsonc` calls the Worker every minute. The gateway runs each job (alerts every 5 minutes, catalog sync every 6 hours, clean-up daily) only when it is due. Each job takes a lock in the database, so two runs never do the same job at once.

## Check that it works

Replace the address with yours.

```
curl https://ai-gateway.<your-subdomain>.workers.dev/healthz
```

Expected: `{"ok":true}`. If you get status 500 with `"The gateway could not start."`, a setting is wrong. Read the log, which names it:

```
npx wrangler@4 tail
```

Then open the dashboard address once, `https://ai-gateway.<your-subdomain>.workers.dev/admin`, with `wrangler tail` running. The first request prints a one-time setup code to the log, in a line like:

```
Setup code: ABCD-EFGH (open https://ai-gateway.<your-subdomain>.workers.dev/admin to finish setup)
```

Open that address, type the code, and make the first admin. The code works once and lasts 24 hours. If you missed it, delete the old one and open `/healthz` again while `wrangler tail` is running:

```
npx wrangler@4 d1 execute DB --remote --command "DELETE FROM login_codes WHERE purpose = 'setup'"
```

Check the schedule. In the Cloudflare dashboard, open the Worker and look at its Logs. Each minute shows one run of the trigger. A job that fails is logged as `gateway: job <name> failed`.

## Try it on your own machine first

Wrangler can run the Worker and a local copy of D1 with no account:

```
npx wrangler@4 dev --local --var GW_MASTER_KEY:$(openssl rand -base64 32) --var PUBLIC_URL:http://localhost:8787
```

Then use `http://localhost:8787` in place of the Worker address above. To run the jobs once, open `http://localhost:8787/cdn-cgi/local/scheduled`.

## What was tried

Tried on a laptop, with Wrangler 4.160.1 and `wrangler dev --local` (a local copy of D1, no Cloudflare account):

- `GET /healthz` answered `{"ok":true}`, and the first request applied 6 migrations.
- `GET /admin/` returned the dashboard page with the security headers. A missing file under `/admin/assets/` gave 404.
- The setup code appeared in the log. The wizard step (`POST /admin/api/setup`) made the first admin. A provider key, a namespace, and a token could then be created.
- `GET /v1/models` listed a model. `POST /v1/run` reached OpenRouter and got HTTP 401, because the key was a made-up one. The gateway answered `provider_error` and wrote a log row.
- The scheduled trigger ran, and all four jobs recorded a run.

Not tried here:

- `wrangler login`, `wrangler d1 create`, `wrangler secret put`, and `wrangler deploy` against a real account. Everything above ran locally.
- A real provider key, so no successful AI answer through the Worker.
- Email through Resend, Postmark, or SES.
- A master key from AWS KMS or Google Cloud KMS on Workers. The code is covered by unit tests with a fake `fetch`.
- A long streamed answer, a catalog sync with thousands of models, and load.

The automated tests run the whole gateway test suite once more on a fake D1 (`TEST_D1=1 pnpm --filter @ai-gateway/gateway test`). The fake enforces D1's limit of 100 bound values per statement and refuses `BEGIN`. It cannot copy D1's speed or its per-request query limit.

## Limits

- No SMTP. Use Resend, Postmark, or SES.
- D1 binds at most 100 values in one statement. The gateway keeps its inserts and `IN (...)` lists under that. One known gap: the Overview page's table of agents by owner binds up to 100 owner ids plus the filter values. With D1 and more than about 90 owners, that table can fail. The rest of the dashboard is not affected.
- D1 has no interactive transactions. The gateway does not need them, except when an admin turns off or demotes a user. That change is one guarded statement, so it stays safe. The clean-up of that user's sessions runs after it.
- Rotating the master key (`rotate-master-key`) runs from Node against `DATABASE_URL`, and it cannot reach D1. To change the master key on Workers today, you would need to export the data. This is not supported yet.
- Cloudflare limits how many queries and how much CPU time one Worker request may use, and how large a D1 database may be. The limits depend on your plan. See https://developers.cloudflare.com/workers/platform/limits/ and https://developers.cloudflare.com/d1/platform/limits/. The catalog sync groups its score updates, but it still makes one update for each model whose price changed. A very large catalog on the free plan may not finish in one run.
- Scheduled runs are checked each minute. A run can start up to a minute late.
- The Worker keeps the migration check and the master key in memory for as long as Cloudflare keeps that copy of the Worker running. A deploy starts new copies.

## Notes

- Do not set `DATABASE_URL`. The Worker uses the `DB` binding.
- To reach the gateway at your own domain, add a route or custom domain to the Worker in the Cloudflare dashboard, then change `PUBLIC_URL`.
- `run_worker_first` in `wrangler.jsonc` makes every request go through the gateway. The dashboard files are served by the gateway, with its security headers, under `/admin`.
