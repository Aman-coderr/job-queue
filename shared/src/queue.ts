import { randomUUID } from "node:crypto";
import type { Job, Prisma } from "@prisma/client";
import { prisma } from "./lib/prisma";

const QUEUE_ID = 1;
export const LEASE_DURATION_MS = 30_000;

export async function setQueuePaused(paused: boolean): Promise<void> {
  await prisma.queueState.update({ where: { id: QUEUE_ID }, data: { paused } });
}

export async function isQueuePaused(): Promise<boolean> {
  const state = await prisma.queueState.findUniqueOrThrow({ where: { id: QUEUE_ID } });
  return state.paused;
}

export async function claimJob(workerId: string) {
  return prisma.$transaction(async (tx) => {
    // A pause update waits for claims in progress and blocks new claims until it commits.
    const [state] = await tx.$queryRaw<{ paused: boolean }[]>`
      SELECT "paused" FROM "QueueState" WHERE "id" = ${QUEUE_ID} FOR SHARE
    `;
    if (!state) throw new Error("Queue state is missing. Apply the database migrations.");
    if (state.paused) return null;

    const [candidate] = await tx.$queryRaw<{ id: string; now: Date }[]>`
      SELECT "id", timezone('UTC', clock_timestamp()) AS "now"
      FROM "Job"
      WHERE "status" IN ('WAITING', 'RETRYING')
        AND ("scheduledAt" IS NULL OR "scheduledAt" <= timezone('UTC', CURRENT_TIMESTAMP))
      ORDER BY CASE
        WHEN "priority" = 0 AND "createdAt" <= timezone('UTC', CURRENT_TIMESTAMP) - INTERVAL '1 minute'
          THEN 1 ELSE "priority"
        END DESC, "createdAt", "id"
      LIMIT 1 FOR UPDATE SKIP LOCKED
    `;
    if (!candidate) return null;

    const job = await tx.job.findUniqueOrThrow({ where: { id: candidate.id } });
    const claimToken = randomUUID();
    const firstClaimedAt = job.firstClaimedAt ?? candidate.now;
    const updated = await tx.job.update({
      where: { id: job.id },
      data: {
        status: "PROCESSING",
        scheduledAt: null,
        claimToken,
        leaseExpiresAt: new Date(candidate.now.getTime() + LEASE_DURATION_MS),
        firstClaimedAt,
        logs: { create: { workerId, event: "PROCESSING" } },
      },
    });
    return { ...updated, claimToken, firstClaimedAt };
  });
}

type Claim = Pick<Job, "id"> & { claimToken: string };
type Outcome =
  | { resultUrl?: string }
  | { error: string; retryable: boolean };

export async function renewJobLease({ id, claimToken }: Claim): Promise<boolean> {
  const count = await prisma.$executeRaw`
    UPDATE "Job"
    SET "leaseExpiresAt" = timezone('UTC', clock_timestamp()) + ${LEASE_DURATION_MS} * INTERVAL '1 millisecond'
    WHERE "id" = ${id} AND "status" = 'PROCESSING'
      AND "claimToken" = ${claimToken} AND "leaseExpiresAt" > timezone('UTC', clock_timestamp())
  `;
  return count === 1;
}

async function recordFailure(
  tx: Prisma.TransactionClient,
  job: Job,
  now: Date,
  error: string,
  retryable: boolean,
  workerId: string,
  duration?: number,
) {
  const canRetry = retryable && job.retries < job.maxRetries;
  const retries = canRetry ? job.retries + 1 : job.retries;
  const status = canRetry ? "RETRYING" : "DEAD_LETTER";
  return tx.job.update({
    where: { id: job.id },
    data: {
      status,
      retries,
      lastError: error,
      scheduledAt: canRetry ? new Date(now.getTime() + Math.min(2 ** retries, 3600) * 1000) : null,
      claimToken: null,
      leaseExpiresAt: null,
      logs: { create: { workerId, event: status, error, duration: duration ?? null } },
    },
  });
}

export async function recoverExpiredJob(workerId: string) {
  return prisma.$transaction(async (tx) => {
    const [candidate] = await tx.$queryRaw<{ id: string; now: Date }[]>`
      SELECT "id", timezone('UTC', clock_timestamp()) AS "now"
      FROM "Job"
      WHERE "status" = 'PROCESSING'
        AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= timezone('UTC', CURRENT_TIMESTAMP))
      ORDER BY "leaseExpiresAt" NULLS FIRST, "id"
      LIMIT 1 FOR UPDATE SKIP LOCKED
    `;
    if (!candidate) return null;

    const job = await tx.job.findUniqueOrThrow({ where: { id: candidate.id } });
    // A pre-migration email may already have been sent without a provider idempotency key.
    const legacyEmail = job.type === "EMAIL" && job.claimToken === null;
    const error = legacyEmail ? "Email delivery unknown after upgrade. Review before resending."
      : "Worker lease expired before the job was finalized";
    return recordFailure(tx, job, candidate.now, error, !legacyEmail, workerId);
  });
}

export async function finishJob({ id, claimToken }: Claim, workerId: string, duration: number, outcome: Outcome) {
  return prisma.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<{ now: Date }[]>`
      SELECT timezone('UTC', clock_timestamp()) AS "now" FROM "Job"
      WHERE "id" = ${id} AND "status" = 'PROCESSING'
        AND "claimToken" = ${claimToken} AND "leaseExpiresAt" > timezone('UTC', clock_timestamp())
      FOR UPDATE
    `;
    if (!current) return null;

    if ("error" in outcome) {
      const job = await tx.job.findUniqueOrThrow({ where: { id } });
      return recordFailure(tx, job, current.now, outcome.error, outcome.retryable, workerId, duration);
    }

    return tx.job.update({
      where: { id },
      data: {
        status: "COMPLETED",
        completedAt: current.now,
        lastError: null,
        claimToken: null,
        leaseExpiresAt: null,
        resultUrl: outcome.resultUrl ?? null,
        logs: { create: { workerId, event: "COMPLETED", duration } },
      },
    });
  });
}
