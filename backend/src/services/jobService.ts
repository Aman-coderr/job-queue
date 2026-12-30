import { randomUUID } from "node:crypto";
import { prisma, publishJobUpdate } from "shared";
import type { Prisma } from "shared";
import { renderDemoEmail, reserveEmailJobQuota } from "./emailJobPolicy";

type JobRequest =
  | { type: "EMAIL"; payload: { to: string; body: string; recipientConsent: true } }
  | { type: "IMAGE_RESIZE"; payload: { uploadId: string; width: number; height: number } }
  | { type: "DUMMY"; payload: { duration: number; failRate: number } };

export class ImageUploadNotFoundError extends Error {}
export class PendingJobLimitError extends Error {}

const MAX_PENDING_JOBS = 100;

export async function createJob(
  userId: string,
  { type, payload, priority }: JobRequest & { priority: "HIGH" | "NORMAL" },
  idempotencyKey?: string,
  clientIp?: string,
): Promise<{ jobId: string; duplicate: boolean }> {
  if (type === "IMAGE_RESIZE") {
    const upload = await prisma.imageUpload.findUnique({
      where: { id: payload.uploadId, userId },
      select: { id: true },
    });
    if (!upload) throw new ImageUploadNotFoundError("Image upload not found");
  }

  return prisma.$transaction(async (tx) => {
    // Serialize submissions for this account so simultaneous requests honor the same quota.
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;

    if (idempotencyKey) {
      const existing = await tx.job.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
        select: { id: true },
      });
      if (existing) return { jobId: existing.id, duplicate: true };
    }

    const pending = await tx.job.count({
      where: { userId, status: { in: ["WAITING", "PROCESSING", "RETRYING"] } },
    });
    if (pending >= MAX_PENDING_JOBS) {
      throw new PendingJobLimitError(`An account can have up to ${MAX_PENDING_JOBS} pending jobs`);
    }

    const emailJobId = type === "EMAIL" ? randomUUID() : undefined;
    if (type === "EMAIL" && emailJobId) {
      await reserveEmailJobQuota(tx, emailJobId, userId, clientIp, payload.to);
    }

    const job = await tx.job.create({
      data: {
        ...(emailJobId && { id: emailJobId }),
        userId,
        type,
        priority: priority === "HIGH" ? 1 : 0,
        payload: type === "EMAIL" ? renderDemoEmail(payload) : payload,
        ...(idempotencyKey && { idempotencyKey }),
        logs: { create: { event: "WAITING" } },
      },
      select: { id: true },
    });
    return { jobId: job.id, duplicate: false };
  });
}

const leaseFields = { claimToken: true, leaseExpiresAt: true, firstClaimedAt: true } as const;

export async function getJobById(userId: string, jobId: string) {
  return prisma.job.findFirst({
    where: { id: jobId, userId },
    omit: leaseFields,
    include: { logs: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });
}

export async function listJobs(
  userId: string,
  filters: { status?: Prisma.JobWhereInput["status"]; type?: Prisma.JobWhereInput["type"]; search?: string | undefined },
  page: number,
  limit: number,
) {
  const search = filters.search;
  const matchingTypes = search
    ? (["EMAIL", "IMAGE_RESIZE", "DUMMY"] as const).filter((type) => type.toLowerCase().includes(search.toLowerCase()))
    : [];
  const jobs = await prisma.job.findMany({
    where: {
      userId,
      ...(filters.status && { status: filters.status }),
      ...(filters.type && { type: filters.type }),
      ...(search && {
        OR: [
          { id: { contains: search, mode: "insensitive" } },
          { idempotencyKey: { contains: search, mode: "insensitive" } },
          { type: { in: [...matchingTypes] } },
          ...["to", "subject", "body", "uploadId", "fileUrl"].map(path => ({
            payload: { path: [path], string_contains: search, mode: "insensitive" as const },
          })),
        ],
      }),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * limit,
    take: limit + 1,
    omit: leaseFields,
  });
  return { jobs: jobs.slice(0, limit), hasMore: jobs.length > limit };
}

export async function getJobMetrics(userId: string) {
  const bucketMs = 5 * 60_000;
  const currentBucket = Math.floor(Date.now() / bucketMs);
  const start = new Date((currentBucket - 11) * bucketMs);
  const [counts, throughput] = await Promise.all([
    prisma.job.groupBy({ by: ["status", "type", "priority"], where: { userId }, _count: true }),
    prisma.$queryRaw<{ bucket: number; completed: number; failed: number }[]>`
      SELECT FLOOR(EXTRACT(EPOCH FROM l."createdAt") / 300)::int AS bucket,
        COUNT(*) FILTER (WHERE l."event" = 'COMPLETED')::int AS completed,
        COUNT(*) FILTER (WHERE l."event" <> 'COMPLETED')::int AS failed
      FROM "JobLog" l JOIN "Job" j ON j.id = l."jobId"
      WHERE j."userId" = ${userId} AND l."createdAt" >= ${start}
        AND (l."event" IN ('COMPLETED', 'DEAD_LETTER') OR (l."event" = 'FAILED' AND j."status" = 'FAILED'))
      GROUP BY 1
    `,
  ]);
  const byStatus = { WAITING: 0, PROCESSING: 0, COMPLETED: 0, FAILED: 0, RETRYING: 0, DEAD_LETTER: 0, CANCELLED: 0 };
  const byType = { EMAIL: 0, IMAGE_RESIZE: 0, DUMMY: 0 };
  let queueHigh = 0;
  let total = 0;
  for (const group of counts) {
    byStatus[group.status] += group._count;
    byType[group.type] += group._count;
    total += group._count;
    if (group.status === "WAITING" && group.priority === 1) queueHigh += group._count;
  }
  const byBucket = new Map(throughput.map((entry) => [entry.bucket, entry]));
  return {
    waiting: byStatus.WAITING,
    processing: byStatus.PROCESSING,
    completed: byStatus.COMPLETED,
    failed: byStatus.FAILED,
    retrying: byStatus.RETRYING,
    deadLetter: byStatus.DEAD_LETTER,
    total,
    queueHigh,
    queueNormal: byStatus.WAITING - queueHigh,
    byType,
    throughput: Array.from({ length: 12 }, (_, index) => {
      const bucket = currentBucket - 11 + index;
      const counts = byBucket.get(bucket);
      return { start: new Date(bucket * bucketMs), completed: counts?.completed ?? 0, failed: counts?.failed ?? 0 };
    }),
  };
}

export async function cancelJob(userId: string, jobId: string) {
  const outcome = await prisma.$transaction(async (tx) => {
    const { count } = await tx.job.updateMany({
      where: { id: jobId, userId, status: { in: ["WAITING", "RETRYING"] } },
      data: { status: "CANCELLED", scheduledAt: null },
    });

    if (count === 0) {
      const job = await tx.job.findFirst({
        where: { id: jobId, userId },
        select: { status: true },
      });
      if (!job) return { result: "NOT_FOUND" as const };
      return { result: "NOT_CANCELLABLE" as const, status: job.status };
    }

    await tx.jobLog.create({ data: { jobId, event: "CANCELLED" } });
    return { result: "CANCELLED" as const };
  });

  if (outcome.result === "CANCELLED") {
    void publishJobUpdate(jobId, userId, "CANCELLED").catch(console.error);
  }
  return outcome;
}
