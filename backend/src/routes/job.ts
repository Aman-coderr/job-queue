import express from "express";
import multer from "multer";
import { z } from "zod";
import { createJob, cancelJob, ImageUploadNotFoundError, PendingJobLimitError } from "../services/jobService";
import { getJobById, listJobs, getJobMetrics } from "../services/jobService";
import { jobSchema, idempotencyKeySchema } from "../validators/jobValidator";
import { jobRateLimiter, uploadRateLimiter } from "../middleware/rateLimitMiddleware";
import { EmailJobPolicyError } from "../services/emailJobPolicy";
import { authMiddleware } from "../middleware/authMiddleware";
import { upload } from "../config/upload";
import { isQueuePaused, prisma, setQueuePaused } from "shared";
const router = express.Router();
const parseUserIds = (value?: string) => new Set((value ?? "").split(",").map((id) => id.trim()).filter(Boolean));
const queueAdminIds = parseUserIds(process.env.QUEUE_ADMIN_USER_IDS);
const listQuery = z.object({
  status: z.enum(["WAITING", "PROCESSING", "COMPLETED", "FAILED", "RETRYING", "DEAD_LETTER", "CANCELLED"]).optional(),
  type: z.enum(["EMAIL", "IMAGE_RESIZE", "DUMMY"]).optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

function requireQueueAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!req.id || !queueAdminIds.has(req.id)) {
    return res.status(403).json({ message: "Queue administrator access required" });
  }
  next();
}

router.post("/create", authMiddleware, jobRateLimiter, async (req, res) => {
  const parsedData = jobSchema.safeParse(req.body);
  if (!parsedData.success) {
    const errors = parsedData.error.issues.map((issue) => issue.message);
    return res.status(400).json({ message: errors.join(",") });
  }
  const rawKey = req.header("Idempotency-Key");
  let idempotencyKey: string | undefined;
  if (rawKey !== undefined) {
    const parsedKey = idempotencyKeySchema.safeParse(rawKey);
    if (!parsedKey.success) {
      return res.status(400).json({ message: "Invalid Idempotency-Key header" });
    }
    idempotencyKey = parsedKey.data;
  }
  try {
    const { jobId, duplicate } = await createJob(req.id!, parsedData.data, idempotencyKey, req.ip);
    res.status(duplicate ? 200 : 201).json({
      message: "Job Created", jobId, duplicate
    });
  }
  catch (e) {
    if (e instanceof EmailJobPolicyError) {
      return res.status(e.status).json({ message: e.message });
    }
    if (e instanceof ImageUploadNotFoundError) {
      return res.status(404).json({ message: e.message });
    }
    if (e instanceof PendingJobLimitError) {
      return res.status(429).json({ message: e.message });
    }
    console.error("Job creation error:", e);
    res.status(500).json({ message: "Something went wrong" });
  }
});

router.get("/workers", authMiddleware, async (_req, res) => {
  const workers = await prisma.worker.findMany({
    where: { lastHeartbeat: { gte: new Date(Date.now() - 5 * 60_000) } },
    orderBy: { lastHeartbeat: "desc" },
  });
  const now = Date.now();
  res.json(workers.map((worker) => ({
    ...worker, ageSeconds: Math.max(0, Math.round((now - worker.lastHeartbeat.getTime()) / 1000)),
  })));
});

router.get("/metrics", authMiddleware, async (req, res) => {
  res.json({ ...await getJobMetrics(req.id!), isPaused: await isQueuePaused() });
});

router.get("/:id", authMiddleware, async (req, res) => {
  try {
    const job = await getJobById(req.id!, req.params.id as string);
    if (!job) {
      return res.status(404).json({ message: "Job not found" });
    }
    res.json(job);
  } catch (e) {
    console.error("Get job error:", e);
    res.status(500).json({ message: "Something went wrong" });
  }
});

router.get("/:id/result", authMiddleware, async (req, res) => {
  try {
    const job = await getJobById(req.id!, req.params.id as string);
    if (!job) {
      return res.status(404).json({ message: "Job not found" });
    }
    if (job.status !== "COMPLETED") {
      return res.status(202).json({ message: `Job is currently ${job.status}`, status: job.status });
    }
    res.json({ resultUrl: job.resultUrl });
  } catch (e) {
    console.error("Get job result error:", e);
    res.status(500).json({ message: "Something went wrong" });
  }
});

router.get("/", authMiddleware, async (req, res) => {
  try {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ message: "Invalid job list filters" });
    const { page, limit, ...filters } = parsed.data;
    const { jobs, hasMore } = await listJobs(req.id!, filters, page, limit);
    res.setHeader("X-Has-More", String(hasMore));
    res.json(jobs);
  } catch (e) {
    console.error("List jobs error:", e);
    res.status(500).json({ message: "Something went wrong" });
  }
});

router.post("/upload", authMiddleware, uploadRateLimiter, (req, res, next) => {
  if (!upload) return res.status(503).json({ message: "Image storage is not configured" });
  upload.single("file")(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({ message: "File too large (max 5MB)" });
      }
      if (err.name === "TimeoutError" || err.$metadata) {
        console.error("Image storage upload failed:", err.name, err.$metadata?.httpStatusCode);
        return res.status(err.name === "TimeoutError" ? 504 : 502).json({
          message: err.name === "TimeoutError" ? "Image storage timed out" : "Image storage rejected the upload",
        });
      }
      return res.status(400).json({ message: err.message });
    }
    next();
  });
}, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ message: "No file uploaded" });
  }
  const file = req.file as Express.MulterS3.File;
  try {
    const { id } = await prisma.imageUpload.create({
      data: { userId: req.id!, objectKey: file.key },
      select: { id: true },
    });
    res.status(201).json({ uploadId: id });
  } catch (error) {
    console.error("Could not record image upload:", error);
    res.status(500).json({ message: "Could not save image upload" });
  }
});

router.post("/:id/cancel", authMiddleware, async (req, res) => {
  try {
    const outcome = await cancelJob(req.id!, req.params.id as string);

    if (outcome.result === "NOT_FOUND") {
      return res.status(404).json({ message: "Job not found" });
    }
    if (outcome.result === "NOT_CANCELLABLE") {
      return res.status(409).json({
        message: `Job is ${outcome.status} and can no longer be cancelled`,
      });
    }
    res.json({ message: "Job cancelled", jobId: req.params.id });
  } catch (e) {
    console.error("Cancel job error:", e);
    res.status(500).json({ message: "Something went wrong" });
  }
});
router.post("/queue/pause", authMiddleware, requireQueueAdmin, async (_req, res) => {
  await setQueuePaused(true);
  res.json({ message: "Queue paused" });
});

router.post("/queue/resume", authMiddleware, requireQueueAdmin, async (_req, res) => {
  await setQueuePaused(false);
  res.json({ message: "Queue resumed" });
});

router.get("/queue/status", authMiddleware, async (req, res) => {
  const paused = await isQueuePaused();
  res.json({ paused, canManage: queueAdminIds.has(req.id!) });
});

export default router;
