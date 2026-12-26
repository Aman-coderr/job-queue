# Queue migration

PostgreSQL now owns job delivery and scheduling. Redis is optional and carries dashboard updates. New jobs and their initial log are committed together. Workers renew a 30-second claim while running. Expired claims are recovered using the job's retry budget, and retry times survive restarts.

## Deploy

1. Stop the old API and workers so they cannot keep consuming Redis jobs or accepting URL-based image jobs.
2. Apply the migrations against the application's PostgreSQL database with `npm run db:migrate`, then regenerate Prisma Client and rebuild the workspaces.
3. Set `QUEUE_ADMIN_USER_IDS` in the backend environment to a comma-separated list of trusted PostgreSQL user IDs. With an empty list, queue controls are disabled for every account. The new queue starts unpaused.
4. Start the updated API, workers, and frontend together. Pending jobs already stored in PostgreSQL are eligible for delivery. Image jobs with legacy URL payloads need to be resubmitted with a fresh upload. Legacy emails left in `PROCESSING` are marked `DEAD_LETTER` for manual review because they could already have been sent.

Pause prevents new claims while allowing previously claimed work to finish. Resume makes due jobs eligible again. Redis queue keys from the previous version are no longer read.

## Image job API

`POST /jobs/upload` accepts a PNG, JPEG, or WebP of up to 5 MB and returns `{ "uploadId": "…" }`. Submit an `IMAGE_RESIZE` job with that ID and integer `width` and `height` values from 1 to 4000. The upload must belong to the submitting account. Workers read from the configured R2 bucket and write a JPEG to a stable result key for that job.

## Verify

Run `npm run build -w shared` and then `npm run test:queue -w shared` with `QUEUE_TEST_DATABASE_URL` set to an empty PostgreSQL test database that has the migrations applied. The test covers pause, priority, exclusive claims, lease expiry and recovery, delayed retries, cancellation eligibility, and dead-letter status.

Email retries use a stable Resend idempotency key. An email whose first claim was at least 23 hours ago goes to `DEAD_LETTER` on the next attempt. This leaves a margin inside Resend's 24-hour deduplication window.
