# Deploy on AWS (ECS or App Runner, with RDS)

Run the gateway image as a container and keep data in RDS for PostgreSQL.

## What you need

- An AWS account and the AWS CLI, signed in.
- An RDS PostgreSQL 16 database that the container can reach.
- An ECR repository for the image.

## Steps

1. Build and push the image.

   ```
   docker build -f deploy/Dockerfile -t gateway .
   aws ecr create-repository --repository-name ai-gateway
   aws ecr get-login-password | docker login --username AWS --password-stdin <account>.dkr.ecr.<region>.amazonaws.com
   docker tag gateway <account>.dkr.ecr.<region>.amazonaws.com/ai-gateway:0.1.0
   docker push <account>.dkr.ecr.<region>.amazonaws.com/ai-gateway:0.1.0
   ```

2. Store the secrets in **Secrets Manager** (or Parameter Store): `GW_MASTER_KEY` (`openssl rand -base64 32`) and the full `DATABASE_URL`.
3. Run the image as one of:
   - **App Runner:** a service from the ECR image, port `8787`, health check path `/healthz`, secrets passed as environment variables from Secrets Manager. Set the minimum number of instances to 1.
   - **ECS on Fargate:** a task definition with the image, container port `8787`, secrets from Secrets Manager, and a service behind an Application Load Balancer. Set the target group health check path to `/healthz`. Set the task's `stopTimeout` to 30.
4. Set `PUBLIC_URL` to the address of the service or load balancer.

## How jobs run

Each container runs its own timer, and jobs lock in the database, so several tasks do not run a job twice. With one or more always-on tasks you need no scheduler.

If you want the jobs to run on a schedule that does not depend on a task being awake (for example App Runner paused), set `CRON_SECRET` (`openssl rand -hex 24`) and create an **EventBridge Scheduler** rule that calls `POST https://<your address>/internal/jobs` every 5 minutes with the header `Authorization: Bearer <CRON_SECRET>`. Use an EventBridge API destination for the HTTPS call.

## Where secrets go

Secrets Manager or Parameter Store, passed to the container as environment variables. Never in the task definition text or the image.

## Check that it works

```
curl https://<your address>/healthz
```

Expected: `{"ok":true}`. The setup code is in the container's CloudWatch log group (search for `Setup code`). Open `/admin` and use it.

## Not run here

No AWS command on this page was run.

## Notes

- Master key from AWS KMS is a separate option. See the configuration guide.
- RDS Proxy runs in transaction mode when pinned sessions are not used. If `DATABASE_URL` points at RDS Proxy or PgBouncer, add `?pgbouncer=true` to it.
