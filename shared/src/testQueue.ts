import { strict as assert } from "node:assert";

async function main() {
  const databaseUrl = process.env.QUEUE_TEST_DATABASE_URL;
  if (!databaseUrl) throw new Error("Set QUEUE_TEST_DATABASE_URL to an empty, migrated test database");
  process.env.DATABASE_URL = databaseUrl;

  const { prisma } = await import("./lib/prisma");
  const { claimJob, finishJob, isQueuePaused, recoverExpiredJob, renewJobLease, setQueuePaused } = await import("./queue");
  try {
    assert.equal(await prisma.job.count(), 0, "Use an empty test database");
    const wasPaused = await isQueuePaused();
    const user = await prisma.user.create({
      data: { email: "queue-test@example.com", passwordHash: "test-only" },
    });
    try {
      const low = await prisma.job.create({ data: { userId: user.id, type: "DUMMY", payload: {} } });
      const high = await prisma.job.create({ data: { userId: user.id, type: "DUMMY", priority: 1, payload: {} } });

      await setQueuePaused(true);
      assert.equal(await claimJob("paused-worker"), null);
      await setQueuePaused(false);

      const claim = await claimJob("first-worker");
      assert.equal(claim?.id, high.id);
      assert.ok(claim);
      assert.ok(await renewJobLease(claim));

      await prisma.job.update({
        where: { id: high.id },
        data: { leaseExpiresAt: new Date(0) },
      });
      assert.equal(await renewJobLease(claim), false);
      assert.equal(await finishJob(claim, "first-worker", 1, {}), null);
      const recovered = await recoverExpiredJob("replacement-worker");
      assert.equal(recovered?.id, high.id);
      assert.equal(recovered?.status, "RETRYING");
      assert.equal(recovered?.retries, 1);
      assert.ok(recovered?.scheduledAt);

      // A future retry and a cancelled job are both ineligible.
      await prisma.job.update({ where: { id: low.id }, data: { status: "CANCELLED" } });
      await prisma.job.update({ where: { id: high.id }, data: { scheduledAt: new Date(Date.now() + 60_000) } });
      assert.equal(await claimJob("early-worker"), null);
      await prisma.job.update({ where: { id: high.id }, data: { scheduledAt: new Date(0) } });
      const claims = await Promise.all([claimJob("worker-a"), claimJob("worker-b")]);
      assert.equal(claims.filter(Boolean).length, 1);
      const replacement = claims[0] ?? claims[1];
      assert.ok(replacement);
      assert.notEqual(replacement.claimToken, claim.claimToken);
      assert.equal(await finishJob(claim, "first-worker", 1, {}), null);

      const completed = await finishJob(replacement, "replacement-worker", 1, {});
      assert.equal(completed?.status, "COMPLETED");
      assert.equal(completed?.claimToken, null);

      const lastAttempt = await prisma.job.create({
        data: { userId: user.id, type: "DUMMY", payload: {}, maxRetries: 0 },
      });
      const finalClaim = await claimJob("worker-c");
      assert.equal(finalClaim?.id, lastAttempt.id);
      assert.ok(finalClaim);
      const dead = await finishJob(finalClaim, "worker-c", 1, { error: "Test failure", retryable: true });
      assert.equal(dead?.status, "DEAD_LETTER");
      assert.equal(dead?.scheduledAt, null);
      const aging = await prisma.job.create({
        data: { userId: user.id, type: "DUMMY", payload: {}, createdAt: new Date(Date.now() - 120_000) },
      });
      await prisma.job.create({ data: { userId: user.id, type: "DUMMY", priority: 1, payload: {} } });
      assert.equal((await claimJob("worker-d"))?.id, aging.id, "An aged normal job must advance under high-priority load");
      console.log("Queue checks passed");
    } finally {
      await prisma.$transaction([
        prisma.jobLog.deleteMany({ where: { job: { userId: user.id } } }),
        prisma.job.deleteMany({ where: { userId: user.id } }),
        prisma.user.delete({ where: { id: user.id } }),
      ]);
      await setQueuePaused(wasPaused);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
