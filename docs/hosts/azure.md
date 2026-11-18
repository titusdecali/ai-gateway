# Deploy on Azure (Container Apps)

Container Apps runs the image. Azure Database for PostgreSQL holds the data.

## What you need

- An Azure subscription and the `az` CLI signed in (`az login`).
- Azure Database for PostgreSQL Flexible Server, version 16, with a database for the gateway.
- An Azure Container Registry for the image.

## Steps

1. Build the image in the registry.

   ```
   az acr build --registry <registry> --image ai-gateway:0.1.0 --file deploy/Dockerfile .
   ```

2. Create the environment and the app. Pass the secrets as Container Apps secrets, then point environment variables at them.

   ```
   az containerapp env create --name gateway-env --resource-group <group> --location <region>
   az containerapp create --name ai-gateway --resource-group <group> --environment gateway-env \
     --image <registry>.azurecr.io/ai-gateway:0.1.0 --registry-server <registry>.azurecr.io \
     --target-port 8787 --ingress external --min-replicas 1 --max-replicas 1 \
     --secrets gw-master-key=<value> database-url=<value> \
     --env-vars GW_MASTER_KEY=secretref:gw-master-key DATABASE_URL=secretref:database-url PUBLIC_URL=https://<your address>
   ```

   Make the master key with `openssl rand -base64 32`.
3. In the app's **Health probes**, set the liveness and readiness probes to HTTP on path `/healthz`, port 8787. Set the termination grace period to 30 seconds.

## How jobs run

With `--min-replicas 1` the container's own timer runs them, and you need no scheduler. If the app may scale to zero, set `CRON_SECRET` (`openssl rand -hex 24`) as a secret and create a **Container Apps job** or a **Logic Apps** recurrence that calls `POST https://<your address>/internal/jobs` every 5 minutes with `Authorization: Bearer <CRON_SECRET>`.

## Where secrets go

Container Apps secrets (or Key Vault references). Not in the image, and not as plain environment values.

## Check that it works

```
curl https://<your address>/healthz
az containerapp logs show --name ai-gateway --resource-group <group> | grep "Setup code"
```

Expected: `{"ok":true}`, then the setup code line. Open `/admin` and use it.

## Not run here

No Azure command on this page was run.

## Notes

- Azure Database for PostgreSQL has a built-in PgBouncer on port 6432, in transaction mode. If you use it, add `?pgbouncer=true` to `DATABASE_URL`. On port 5432 you do not need it.
- The database needs `sslmode=require` in the URL.
