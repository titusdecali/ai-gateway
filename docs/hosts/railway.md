# Deploy on Railway

Railway builds the repository's Dockerfile and runs it next to a Railway Postgres database.

## What you need

- A Railway account and a project.
- The repository on GitHub, connected to Railway.

## Steps

1. In the project, add a **PostgreSQL** database from the "New" menu.
2. Add a service from the GitHub repository.
3. In the service settings, set **Config file path** to `deploy/railway.json`. It selects `deploy/Dockerfile` and the health check `/healthz`.
4. In the service's **Variables**, add these.

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (a reference to the database service; use the service's real name) |
   | `GW_MASTER_KEY` | the output of `openssl rand -base64 32` |
   | `PUBLIC_URL` | the public address Railway gives, such as `https://your-service.up.railway.app` |

   Railway sets `PORT` itself. The gateway reads it.
5. In **Settings, Networking**, generate a domain. Put that address in `PUBLIC_URL`, then redeploy.

## How jobs run

The timer inside the container runs them. Keep one replica, or more: jobs lock in the database. You need no scheduler. If you turn on "Serverless" (sleep when idle), the timer stops while the service sleeps, so leave it off.

## Where secrets go

In the service's Variables. Railway keeps them encrypted and does not show them in logs.

## Check that it works

```
curl https://your-service.up.railway.app/healthz
```

Expected: `{"ok":true}`. In the service's **Deploy logs**, find the line `Setup code: ...`. Open `/admin` and use the code.

## Not run here

Nothing on this page was run against Railway. `deploy/railway.json` was checked only as valid JSON.

## Notes

- If you use a pooled Postgres address, add `?pgbouncer=true` to `DATABASE_URL`.
- Railway waits `drainingSeconds` (30) before it stops the old container. The gateway needs up to 25 seconds to finish open requests.
