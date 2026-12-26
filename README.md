# Job Queue

The Next.js dashboard submits jobs to an Express API. PostgreSQL stores and schedules jobs, and Node.js workers run them. A local setup needs Node.js 24 and PostgreSQL.

## Run locally

1. Run `npm ci`.
2. Copy `.env.example` to `.env`. Generate a random `JWT_SECRET` and paste it into that file. For example, run `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
3. Run `docker compose up -d --wait`, or set `DATABASE_URL` to your own PostgreSQL instance.
4. Run `npm run db:migrate` and `npm run dev`. Open the dashboard at [localhost:3001](http://localhost:3001). Sign up, sign in, and submit a dummy job.

The development command loads the root `.env` and starts all three processes. For separate deployments, supply environment variables to each process. The API listens on port 3000 by default. It exposes `/healthz` for liveness and `/readyz` for database and queue readiness.

## Optional services

- **Redis** provides live dashboard events. The dashboard polls and refreshes after reconnect, and login and job processing work without Redis.
- **Email** requires `RESEND_API_KEY` and `RESEND_FROM_EMAIL` on the worker. Use a sender from a verified Resend domain. Add trusted account IDs to `EMAIL_JOB_USER_IDS` on the API. An empty list disables new email submissions.
- **Image resizing** requires the R2 endpoint, credentials, and bucket on the API and worker. The worker also needs a reachable `R2_PUBLIC_URL` for result links. Without R2, the API can still start and run other job types.
- **Queue controls** require the account ID in `QUEUE_ADMIN_USER_IDS` on the API.

## Deploy and verify

Run the migrations before starting the new version. See [migration notes](docs/queue-migration.md) when upgrading an older checkout. Run `npm run predev` to generate Prisma Client and build the shared package. Build and start the backend and workers with `npm run build -w <workspace>` and `npm run start -w <workspace>`. Build the frontend with `NEXT_PUBLIC_API_URL` set to the public API origin or leave it unset when a same-origin proxy forwards `/auth`, `/jobs`, and `/socket.io`.

The API limits authentication by IP and submissions by account. Rate limits are enforced per API process. The database also caps each account at 100 pending jobs across all API processes. If deployed behind a reverse proxy, set `TRUST_PROXY` to the trusted proxy IPs or CIDRs. Job history is paginated using `page` and `limit`. The `X-Has-More` response header indicates whether another page exists.

Run `npm test` for the build, lint, and validation checks. Set `QUEUE_TEST_DATABASE_URL` to an empty migrated PostgreSQL test database and run `npm run test:queue` for queue integration checks.
