import multer from "multer";
import multerS3 from "multer-s3";
import crypto from "crypto";
import { MAX_IMAGE_BYTES, s3Client } from "shared";
const fileFilter = (req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedTypes = ["image/png", "image/jpeg", "image/webp"];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Only PNG, JPEG, and WEBP images are allowed"));
  }
};

const bucket = process.env.R2_BUCKET_NAME;

export const upload = bucket && process.env.R2_ENDPOINT && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY ? multer({
  storage: multerS3({
    s3: s3Client,
    bucket,
    // R2 does not support object ACL headers. Multer S3 defaults to "private".
    acl: (_req, _file, cb) => cb(null),
    key: (_req, _file, cb) => {
      cb(null, `uploads/${crypto.randomUUID()}`);
    },
  }),
  fileFilter,
  limits: { fileSize: MAX_IMAGE_BYTES },
}) : null;
