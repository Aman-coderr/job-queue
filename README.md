# Job Queue

The Next.js dashboard submits jobs to an Express API. PostgreSQL stores and schedules jobs, and Node.js workers run them. A local setup needs Node.js 24 and PostgreSQL.

## Run locally

1. Run `npm ci`.
2. Copy `.env.example` to `.env`. Generate a random `JWT_SECRET` and paste it into that file. For example, run `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
3. Run `docker compose up -d --wait`, or set `DATABASE_URL` to your own PostgreSQL instance.
4. Run `npm run db:migrate` and `npm run dev`. Open the dashboard at [localhost:3001](http://localhost:3001). Sign up, sign in, and submit a dummy job.

The development command loads the root `.env` and starts all three processes. For deployments, supply environment variables to each service. The API listens on port 3000 by default. It exposes `/health` and `/healthz` for liveness and `/readyz` for database and queue readiness.

## Optional services

- **Redis** provides live dashboard events. The dashboard polls and refreshes after reconnect, and login and job processing work without Redis.
- **Email** requires `RESEND_API_KEY` and `RESEND_FROM_EMAIL` on the worker and the same `REDIS_URL` on every API instance. Any signed-in user can submit a branded test email to one recipient who has agreed to receive it. Limits reset at midnight UTC and allow 2 jobs per account, 2 per recipient, 10 per IP (IPv6 subnet), and 50 across the demo. Pending jobs reserve a slot. Completed jobs keep their slot for the day, and failed or cancelled jobs release theirs on the next submission. Configure `TRUST_PROXY` for your reverse proxy so the API can identify the client IP. Use a sender from a verified Resend domain for delivery to other recipients.
- **Image resizing** requires the R2 endpoint, credentials, and bucket on the API and worker. The worker also needs a reachable `R2_PUBLIC_URL` for result links. Without R2, the API can still start and run other job types.
- **Queue controls** require the account ID in `QUEUE_ADMIN_USER_IDS` on the API.

## Deploy and verify

### Combined Render Free Web Service

Create a single Node Web Service on the Free plan. Leave the root directory at the repository root. Use these settings in the Render dashboard.

| Setting | Value |
| --- | --- |
| Build command | `npm ci --include=dev && npm run predev && npm run build -w backend && npm run build -w workers` |
| Start command | `npm run db:migrate && exec node scripts/start-production.cjs` |
| Health check path | `/readyz` |
| UptimeRobot URL | `https://<your-service>.onrender.com/health` |

The start command applies migrations before launching the service. The `exec` keeps the Node supervisor in the signal path. If migrations are already run separately, use `node scripts/start-production.cjs` directly. The equivalent npm entry point for an already migrated database is `npm run start:production`.

| Environment variable | Value |
| --- | --- |
| `NODE_VERSION` | `24` |
| `DATABASE_URL` | PostgreSQL connection URL, shared by the API and queue runners |
| `JWT_SECRET` | A randomly generated secret for API authentication |
| `PORT` | Supplied by Render. The API binds to this port on `0.0.0.0`. |
| `JOB_WORKER_COUNT` | Optional positive integer. Defaults to `1`, which keeps memory use lower on the Free plan. |
| `REDIS_URL` | Required for email job submission. Also enables live dashboard updates. |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Set when enabling email delivery. |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL` | Set when enabling image resizing. |
| `TRUST_PROXY`, `QUEUE_ADMIN_USER_IDS` | Optional trusted proxy IPs or CIDRs and queue administrator IDs. |

The supervisor starts the compiled API and each queue runner as separate Node processes. If any child exits unexpectedly, the supervisor stops the other children and exits with a failure code for Render to restart the service. On shutdown, the API closes its listener and queue runners finish current work without claiming another job. After 25 seconds, the supervisor terminates any remaining children and existing lease recovery handles interrupted jobs. When Render spins down the Free Web Service, its queue runners stop until the service wakes up. `/health` is a lightweight HTTP check. Use `/readyz` to check PostgreSQL and the queue schema.

### Independent Render API and queue runner

Create a Render Web Service for `backend` and a Render Background Worker for `workers`. Leave the root directory at the repository root for both and use Node.js 24. The `shared` workspace is a library compiled into each service's build environment.

| Service | Build command | Start command |
| --- | --- | --- |
| API | `npm ci && npm run predev && npm run build -w backend` | `npm run start -w backend` |
| Queue runner | `npm ci && npm run predev && npm run build -w workers` | `npm run start -w workers` |

Set the same `DATABASE_URL` on both services and set `JWT_SECRET` on the API. If using Redis, set the same `REDIS_URL` on both so the worker can publish live updates and the API can enforce email quotas. Configure the optional integrations above on the services that use them.

Run `npm run db:migrate` against the production database before starting the new version. On a paid Render API service, this can be its pre-deploy command. See [migration notes](docs/queue-migration.md) when upgrading an older checkout. Set the API health check to `/readyz`. The runner polls PostgreSQL for queued jobs and runs without a public HTTP port.

### Cloudflare Workers frontend

In Cloudflare Workers & Pages, connect this repository to a Worker with the following build settings.

| Setting | Value |
| --- | --- |
| Worker name | `job-queue-frontend` |
| Root directory | Repository root (`/`) |
| Build command | `npm run build:cloudflare -w frontend` |
| Deploy command | `npx wrangler deploy` |
| Build variable `NODE_VERSION` | `24` |
| Build variable `NEXT_PUBLIC_API_URL` | Your deployed API's public HTTPS origin, e.g. `https://your-api.onrender.com` |

Set `NEXT_PUBLIC_API_URL` under **Settings → Build → Build variables and secrets**. Next.js embeds the origin in the frontend during the build. Rebuild and deploy the frontend when the API origin changes.

You can also deploy from the repository root with Node.js 24 and an authorized Cloudflare account:

```sh
npm ci
npx wrangler login
NEXT_PUBLIC_API_URL=https://your-api.onrender.com npm run deploy:frontend
```

The build generates `frontend/out`, which Cloudflare serves as static assets. The browser contacts Render directly for API requests and Socket.IO. To test the deployment, open the Cloudflare URL, sign in, and submit a dummy job. A completed job confirms that the browser, API, database, and queue runner can communicate.

The API limits authentication by IP and submissions by account. Rate limits are enforced per API process. The database also caps each account at 100 pending jobs across all API processes. If deployed behind a reverse proxy, set `TRUST_PROXY` to the trusted proxy IPs or CIDRs. Job history is paginated using `page` and `limit`. The `X-Has-More` response header indicates whether another page exists.

Run `npm test` for the build, lint, and validation checks. Set `QUEUE_TEST_DATABASE_URL` to an empty migrated PostgreSQL test database and run `npm run test:queue` for queue integration checks.
