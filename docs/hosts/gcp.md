# Deploy on Google Cloud (Cloud Run, with Cloud SQL)

Cloud Run runs the image. Cloud SQL holds the data. Cloud Scheduler runs the jobs.

## What you need

- A Google Cloud project with billing, and the `gcloud` CLI signed in.
- A Cloud SQL for PostgreSQL 16 instance, and a database and user on it.

## Steps

1. Build the image and push it.

   ```
   gcloud artifacts repositories create gateway --repository-format=docker --location=<region>
   gcloud builds submit --config=- . <<'EOF'
   steps:
     - name: gcr.io/cloud-builders/docker
       args: ['build', '-f', 'deploy/Dockerfile', '-t', '<region>-docker.pkg.dev/<project>/gateway/gateway:0.1.0', '.']
   images: ['<region>-docker.pkg.dev/<project>/gateway/gateway:0.1.0']
   EOF
   ```

2. Store the secrets in Secret Manager.

   ```
   openssl rand -base64 32 | gcloud secrets create gw-master-key --data-file=-
   openssl rand -hex 24 | gcloud secrets create gw-cron-secret --data-file=-
   printf '%s' 'postgres://USER:PASSWORD@/DB?host=/cloudsql/<project>:<region>:<instance>' | gcloud secrets create gw-database-url --data-file=-
   ```

3. Deploy to Cloud Run.

   ```
   gcloud run deploy ai-gateway \
     --image <region>-docker.pkg.dev/<project>/gateway/gateway:0.1.0 \
     --region <region> --port 8787 --allow-unauthenticated \
     --min-instances 1 --no-cpu-throttling \
     --add-cloudsql-instances <project>:<region>:<instance> \
     --set-secrets GW_MASTER_KEY=gw-master-key:latest,DATABASE_URL=gw-database-url:latest,CRON_SECRET=gw-cron-secret:latest \
     --set-env-vars PUBLIC_URL=https://<your address>
   ```

   `--min-instances 1 --no-cpu-throttling` keeps the timer inside the container running. Cloud Run slows a container's CPU between requests otherwise.
4. Set the startup probe to `/healthz` in the service's settings (Container, Health checks).

## How jobs run

With the settings above, the container's own timer runs them. If you scale to zero instead, create a **Cloud Scheduler** job that calls the jobs route every 5 minutes:

```
gcloud scheduler jobs create http gateway-jobs --location <region> --schedule "*/5 * * * *" \
  --http-method POST --uri https://<your address>/internal/jobs \
  --headers "Authorization=Bearer <CRON_SECRET>"
```

Use the value stored in `gw-cron-secret`. A wrong or missing secret gives 401. With no `CRON_SECRET` set, the route is 404.

## Where secrets go

Secret Manager, passed to Cloud Run with `--set-secrets`.

## Check that it works

```
curl https://<your address>/healthz
gcloud run services logs read ai-gateway --region <region> | grep "Setup code"
```

Expected: `{"ok":true}`, then the setup code line. Open `/admin` and use it.

## Not run here

No Google Cloud command on this page was run.

## Notes

- Cloud SQL's built-in connector (the `/cloudsql/...` socket) does not use a pooler. If you put PgBouncer in front in transaction mode, add `?pgbouncer=true` to `DATABASE_URL`.
- Cloud Run stops a container after sending SIGTERM and waiting up to 10 seconds by default. The gateway wants up to 25. Set the request timeout and use a second-generation environment, or accept that long requests may be cut.
