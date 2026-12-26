import { addAbortSignal, Readable } from "node:stream";
import sharp from "sharp";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { MAX_IMAGE_BYTES, MAX_IMAGE_DIMENSION, prisma, s3Client } from "shared";
import { PermanentJobError } from "./permanentJobError";

function isImagePayload(payload: unknown): payload is { uploadId: string; width: number; height: number } {
  if (!payload || typeof payload !== "object") return false;
  const { uploadId, width, height } = payload as Record<string, unknown>;
  return typeof uploadId === "string" && [width, height].every(
    (value) => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_IMAGE_DIMENSION
  );
}

export async function imageResizeExecutor(
  jobId: string,
  userId: string,
  payload: unknown,
  signal: AbortSignal,
): Promise<string> {
  if (!isImagePayload(payload)) {
    throw new PermanentJobError("Image jobs require an uploaded image. Upload the file and submit a new job.");
  }

  const upload = await prisma.imageUpload.findUnique({
    where: { id: payload.uploadId, userId },
    select: { objectKey: true },
  });
  if (!upload) throw new PermanentJobError("Image upload not found");

  const bucket = process.env.R2_BUCKET_NAME;
  const publicUrl = process.env.R2_PUBLIC_URL;
  if (!bucket || !publicUrl) throw new Error("Image storage is not configured");

  const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const { Body, ContentLength } = await s3Client.send(
    new GetObjectCommand({ Bucket: bucket, Key: upload.objectKey }),
    { abortSignal: downloadSignal },
  );
  if (!(Body instanceof Readable)) throw new Error("Image storage returned no readable body");
  if (ContentLength !== undefined && ContentLength > MAX_IMAGE_BYTES) {
    Body.destroy();
    throw new PermanentJobError("Image exceeds the 5 MB upload limit");
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of addAbortSignal(downloadSignal, Body)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_IMAGE_BYTES) throw new PermanentJobError("Image exceeds the 5 MB upload limit");
    chunks.push(buffer);
  }

  const image = sharp(Buffer.concat(chunks, bytes), { limitInputPixels: 24_000_000 }).timeout({ seconds: 15 });
  let resized: Buffer;
  try {
    const { format } = await image.metadata();
    if (format !== "png" && format !== "jpeg" && format !== "webp") {
      throw new Error("Unsupported image format");
    }
    resized = await image.resize(payload.width, payload.height).jpeg().toBuffer();
  } catch {
    throw new PermanentJobError("Image could not be decoded or resized within the supported limits");
  }

  const resultKey = `resized-${jobId}.jpg`;
  await s3Client.send(
    new PutObjectCommand({ Bucket: bucket, Key: resultKey, Body: resized, ContentType: "image/jpeg" }),
    { abortSignal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
  );
  return `${publicUrl.replace(/\/+$/, "")}/${resultKey}`;
}
