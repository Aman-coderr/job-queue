import { S3Client } from "@aws-sdk/client-s3";

export const s3Client = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT!,
  requestChecksumCalculation: "WHEN_REQUIRED",
  maxAttempts: 2,
  requestHandler: {
    connectionTimeout: 4_000,
    requestTimeout: 10_000,
    throwOnRequestTimeout: true,
  },
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID as string,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY as string,
  },
});

