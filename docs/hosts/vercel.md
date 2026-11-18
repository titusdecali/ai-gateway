# Deploy on Vercel

Vercel runs the gateway as a function that starts when a request comes. It keeps no files and runs no timer, so you need Postgres outside Vercel and Vercel Cron for jobs.

## What you need

- A Vercel account. Cron every 5 minutes needs the Pro plan. The Hobby plan allows one run a day, which means alerts are slow.
- A Postgres database that Vercel can reach (Neon, Supabase, RDS). Serverless hosts open many short connections, so use the database's pooled address. Add `?pgbouncer=true` to it. The gateway then turns off prepared statements.
- The Vercel CLI: `npm install --global vercel`.

## Steps

1. Create the project with its **Root Directory** set to `deploy`. Leave "Include source files outside of the Root Directory" on. `deploy/vercel.json` holds the install and build commands, the function, and the cron entry.

   ```
   vercel link
   ```

2. Add the variables. Each command asks for the value and where to use it (choose Production).

   ```
   vercel env add DATABASE_URL
   vercel env add GW_MASTER_KEY
   vercel env add PUBLIC_URL
   vercel env add CRON_SECRET
   ```

   Make `GW_MASTER_KEY` with `openssl rand -base64 32` and `CRON_SECRET` with `openssl rand -hex 24`. `PUBLIC_URL` is your Vercel address, such as `https://your-project.vercel.app`.

3. Deploy.

   ```
   vercel deploy --prod
   ```

## How jobs run

`deploy/vercel.json` has a cron entry. Every 5 minutes Vercel calls `GET /internal/jobs` and sends `Authorization: Bearer <CRON_SECRET>`. Vercel does this by itself when the `CRON_SECRET` variable exists. The gateway answers 401 if the secret is wrong and 404 if `CRON_SECRET` is not set. Each job runs only when it is due, so a call that finds nothing to do is cheap.

## Where secrets go

In the Vercel project's environment variables. Do not put them in `vercel.json`.

## Check that it works

```
curl https://your-project.vercel.app/healthz
```

Expected: `{"ok":true}`. Read the setup code in the project's **Logs** (search for `Setup code`). It prints when a copy of the function starts, no user exists yet, and no live code exists. A live code is never replaced, so the one you read stays valid for 24 hours. Open `/admin` and use it.

Call the jobs by hand:

```
curl -H "Authorization: Bearer $CRON_SECRET" https://your-project.vercel.app/internal/jobs
```

Expected: JSON that starts with `{"results":{`.

## Not run here

Nothing was deployed. These parts were run on this machine: the build command, and the built function started with Node against a local Postgres (with `?pgbouncer=true`), answering `/healthz`, `/admin`, and `/internal/jobs`. These parts were not tried: Vercel's own build, the `rewrites` entry (check that the function sees the original path), the function limits, and the cron call.

## Notes

- Each function copy opens at most 3 database connections.
- A call can last at most 60 seconds (`maxDuration`). A long catalog sync may need a higher limit on a paid plan.
- Streaming answers may be cut by the function's time limit.
