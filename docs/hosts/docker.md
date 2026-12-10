# Run the gateway with Docker Compose

Use this on one machine that has Docker: a laptop, a VM, or a server. It starts the gateway, Postgres 16, and (when asked) Mailpit.

## What you need

- Docker with the Compose plugin. Check with `docker compose version`.
- The repository on that machine.

## Steps

1. Go to the deploy folder and make your env file.

   ```
   cd deploy
   cp .env.example .env
   ```

2. Put two secrets in `deploy/.env`. Make each one with the command shown, and paste the output after the `=`.

   ```
   openssl rand -base64 32   # GW_MASTER_KEY
   openssl rand -hex 24      # POSTGRES_PASSWORD
   ```

   Keep `GW_MASTER_KEY` somewhere safe. Without it, the provider keys you store cannot be read again.

3. Set `PUBLIC_URL` in the same file to the address people will type. On your own machine, keep `http://localhost:8787`.

4. Start it.

   ```
   docker compose up -d --build
   ```

   The first build takes a few minutes. Expected end of the output: the three lines `Container ... Started` or `Healthy` for `postgres` and `gateway`.

5. To also catch emails in a local inbox, add the dev profile and set `SMTP_URL=smtp://mailpit:1025` and `EMAIL_FROM=gateway@example.com` in `deploy/.env`.

   ```
   docker compose --profile dev up -d
   ```

   Read the mail at http://localhost:8025.

## How jobs run

The gateway runs its own jobs (alerts, catalog sync, cleanup) from a timer inside the container. You need no scheduler. Run only one gateway container per database, or several: each job takes a lock in the database, so two containers never run the same job at once.

## Where secrets go

Only in `deploy/.env`. The compose file holds none. `.env` is ignored by git. Do not commit it.

## Check that it works

```
curl http://localhost:8787/healthz
```

Expected: `{"ok":true}`. If you get `{"ok":false}` with status 503, the gateway cannot reach Postgres. Run `docker compose logs postgres gateway`.

Open http://localhost:8787 within an hour of the first start. The setup page asks for your name, email and a password, then your provider key, the models to allow, and your first app.

After that hour, setup asks for a one-time code from the log, so a stranger cannot take over the gateway:

```
docker compose logs gateway | grep "Setup code"
```

Expected: a line like `Setup code: ABCD-EFGH (open http://localhost:8787/admin to finish setup)`. Type the code on the setup page.

Stop and start again. Your data stays in the `pgdata` volume:

```
docker compose down
docker compose up -d
```

`docker compose down -v` deletes the volume and all data.

## Notes

- The gateway answers only on this machine (`127.0.0.1:8787`). To reach it from other machines, put a proxy in front. See [vm.md](vm.md).
- When you stop the container, the gateway finishes open requests for up to 25 seconds. The compose file gives it 30.
- Postgres must be a normal connection. If it sits behind a transaction-mode pooler such as PgBouncer, add `?pgbouncer=true` to `DATABASE_URL`. The gateway then turns off prepared statements and removes that value from the URL.
