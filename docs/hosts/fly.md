# Deploy on Fly.io

Fly runs the image as a Machine. Use Fly Postgres, Supabase, Neon, or any Postgres 16 you can reach.

## What you need

- A Fly account and `flyctl` signed in (`fly auth login`).
- A Postgres database and its connection URL.

## Steps

1. Make the app without deploying yet. Run this from the repository root.

   ```
   fly launch --no-deploy --name <your-app> --dockerfile deploy/Dockerfile --internal-port 8787
   ```

2. Open the `fly.toml` it wrote. Make sure the `[http_service]` block keeps `auto_stop_machines = "off"`, `min_machines_running = 1`, and add a health check and a kill timeout:

   ```toml
   kill_timeout = 30

   [[http_service.checks]]
     path = "/healthz"
     interval = "15s"
     timeout = "5s"
     grace_period = "20s"
     method = "GET"
   ```

3. Set the secrets. They are stored encrypted by Fly.

   ```
   fly secrets set GW_MASTER_KEY="$(openssl rand -base64 32)" DATABASE_URL="postgres://..." PUBLIC_URL="https://<your-app>.fly.dev"
   ```

4. Deploy.

   ```
   fly deploy
   ```

## How jobs run

With one Machine always running, the timer inside the container runs them. If you let Machines stop when idle, the timer stops too. Then set `CRON_SECRET` (`openssl rand -hex 24`) with `fly secrets set`, and call `POST https://<your-app>.fly.dev/internal/jobs` every 5 minutes with the header `Authorization: Bearer <CRON_SECRET>` from any scheduler (for example a GitHub Actions schedule).

## Where secrets go

`fly secrets set`. Not in `fly.toml`.

## Check that it works

```
curl https://<your-app>.fly.dev/healthz
fly logs | grep "Setup code"
```

Expected: `{"ok":true}`, then the setup code line. Open `/admin` and use it.

## Not run here

No Fly command on this page was run.

## Notes

- Fly's own Postgres has no pooler by default. If you use a pooled address in transaction mode, add `?pgbouncer=true` to `DATABASE_URL`.
- `kill_timeout = 30` lets the gateway finish open requests (up to 25 seconds) before Fly stops it.
