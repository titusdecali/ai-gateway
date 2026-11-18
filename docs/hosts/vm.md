# Run on a plain VM (Compose behind Caddy)

Use this for one Linux VM that you control, with a domain name. Caddy gets the HTTPS certificate and passes requests to the gateway.

## What you need

- A Linux VM with Docker and the Compose plugin, and ports 80 and 443 open.
- A domain name whose DNS record points at the VM, for example `gateway.example.com`.

## Steps

1. Follow steps 1 to 4 of [docker.md](docker.md), with one change: set `PUBLIC_URL=https://gateway.example.com` in `deploy/.env`.

2. Install Caddy. On Debian or Ubuntu, follow https://caddyserver.com/docs/install#debian-ubuntu-raspbian.

3. Put this in `/etc/caddy/Caddyfile`:

   ```
   gateway.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

4. Reload Caddy.

   ```
   sudo systemctl reload caddy
   ```

The gateway already listens only on `127.0.0.1:8787`, so the world reaches it only through Caddy.

## How jobs run

The timer inside the gateway container runs them. You need no scheduler.

## Where secrets go

In `deploy/.env` on the VM. Set the file mode so only your user can read it: `chmod 600 deploy/.env`.

## Check that it works

```
curl https://gateway.example.com/healthz
docker compose -f deploy/docker-compose.yml logs gateway | grep "Setup code"
```

Expected: `{"ok":true}`, then the setup code line. Open `https://gateway.example.com/admin` and use the code.

## Not run here

The Caddy steps were not run when this page was written. The Compose part was.

## Notes

- Back up the `pgdata` volume, and keep a copy of `GW_MASTER_KEY` apart from it.
- Postgres behind a transaction-mode pooler needs `?pgbouncer=true` on `DATABASE_URL`. The bundled Postgres does not need it.
