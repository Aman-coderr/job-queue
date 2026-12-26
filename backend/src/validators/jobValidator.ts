import * as z from "zod";
import { MAX_DUMMY_DURATION_SECONDS, MAX_IMAGE_DIMENSION } from "shared";

const emailPayloadSchema = z.object({
  to: z.string().email(),
  subject: z.string().min(1).max(255),
  body: z.string().min(1).max(20_000),
});

const imageResizePayloadSchema = z.object({
  uploadId: z.string().uuid(),
  width: z.number().int().positive().max(MAX_IMAGE_DIMENSION),
  height: z.number().int().positive().max(MAX_IMAGE_DIMENSION),
});

const dummyPayloadSchema = z.object({
  duration: z.number().positive().max(MAX_DUMMY_DURATION_SECONDS),
  failRate: z.number().min(0).max(1),
});

const prioritySchema = z.enum(["HIGH", "NORMAL"]);

export const idempotencyKeySchema = z.string().trim().min(1).max(255);

export const jobSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("EMAIL"), priority: prioritySchema, payload: emailPayloadSchema }),
  z.object({ type: z.literal("IMAGE_RESIZE"), priority: prioritySchema, payload: imageResizePayloadSchema }),
  z.object({ type: z.literal("DUMMY"), priority: prioritySchema, payload: dummyPayloadSchema }),
])

