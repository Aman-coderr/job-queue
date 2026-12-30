import "dotenv/config";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  claimJob, finishJob, LEASE_DURATION_MS, prisma, publishJobUpdate, recoverExpiredJob, redisClient, renewJobLease,
} from "shared";
import { emailSender } from "./executors/emailExecutor";
import { dummyExecutor } from "./executors/dummyExecutor";
import { imageResizeExecutor } from "./executors/imageResizeExecutor";
import { PermanentJobError } from "./executors/permanentJobError";
import { registerWorker, startHeartbeatLoop } from "./heartbeat";

const workerId = process.env.WORKER_ID || `worker-${randomUUID()}`;
type ClaimedJob = NonNullable<Awaited<ReturnType<typeof claimJob>>>;
let stopping = false;
function stopClaiming() {
  stopping = true;
}
process.on("SIGTERM", stopClaiming);
process.on("SIGINT", stopClaiming);

function notify(job: { id: string; userId: string; status: string }) {
  void publishJobUpdate(job.id, job.userId, job.status).catch((error) => {
    console.error(`[${workerId}] Could not publish status for ${job.id}:`, error);
  });
}

async function setWorkerBusy(busy: boolean) {
  await prisma.worker.update({
    where: { id: workerId },
    data: { status: busy ? "BUSY" : "IDLE", activeJobs: busy ? 1 : 0 },
  }).catch((error) => console.error(`[${workerId}] Could not update worker status:`, error));
}

async function execute(job: ClaimedJob, signal: AbortSignal): Promise<string | undefined> {
  const payload = job.payload;
  if (job.type === "IMAGE_RESIZE") {
    return imageResizeExecutor(job.id, job.userId, payload, signal);
  }
  if (job.type === "EMAIL") {
    const { to, subject, body } = payload as { to: string; subject: string; body: string };
    await emailSender(job.id, job.firstClaimedAt, to, subject, body, signal);
  } else {
    const { duration, failRate } = payload as { duration: number; failRate: number };
    await dummyExecutor(duration, failRate, signal);
  }
}

async function processJob(job: ClaimedJob) {
  const started = Date.now();
  const abort = new AbortController();
  let renewing = false;
  const heartbeat = setInterval(async () => {
    if (renewing || abort.signal.aborted) return;
    renewing = true;
    try {
      if (!await renewJobLease(job)) abort.abort(new Error("Job lease lost"));
    } catch (error) {
      console.error(`[${workerId}] Could not renew lease for ${job.id}:`, error);
      abort.abort(error);
    } finally {
      renewing = false;
    }
  }, LEASE_DURATION_MS / 3);

  try {
    notify(job);
    await setWorkerBusy(true);
    let outcome: Parameters<typeof finishJob>[3];
    try {
      abort.signal.throwIfAborted();
      const resultUrl = await execute(job, abort.signal);
      outcome = resultUrl === undefined ? {} : { resultUrl };
    } catch (error) {
      outcome = {
        error: error instanceof Error ? error.message : String(error),
        retryable: !(error instanceof PermanentJobError),
      };
    }

    const finished = await finishJob(job, workerId, Date.now() - started, outcome);
    if (finished) notify(finished);
  } finally {
    clearInterval(heartbeat);
    await setWorkerBusy(false);
  }
}

export default async function worker() {
  while (!stopping) {
    try {
      const recovered = await recoverExpiredJob(workerId);
      if (recovered) notify(recovered);
      if (stopping) break;

      const job = await claimJob(workerId);
      if (job) await processJob(job);
      else if (!recovered) await delay(1000);
    } catch (error) {
      console.error(`[${workerId}] Queue operation failed:`, error);
      await delay(1000);
    }
  }
}

async function start() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  while (!stopping) {
    try {
      await registerWorker(workerId);
      break;
    } catch (error) {
      console.error(`[${workerId}] Waiting for the worker database:`, error);
      await delay(5000);
    }
  }
  if (stopping) return;
  const heartbeat = startHeartbeatLoop(workerId);
  try {
    await worker();
  } finally {
    clearInterval(heartbeat);
  }
}

start().finally(async () => {
  redisClient?.disconnect();
  await prisma.$disconnect();
}).catch((error) => {
  console.error(`[${workerId}] Worker startup failed:`, error);
  process.exit(1);
});
