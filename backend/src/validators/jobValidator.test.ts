import { strict as assert } from "node:assert";
import { test } from "node:test";
import { jobSchema } from "./jobValidator";

test("dummy job duration is bounded", () => {
  const submission = { type: "DUMMY", priority: "NORMAL" };
  assert.ok(jobSchema.safeParse({ ...submission, payload: { duration: 60, failRate: 0 } }).success);
  assert.equal(jobSchema.safeParse({ ...submission, payload: { duration: 61, failRate: 0 } }).success, false);
});

test("image jobs require an upload ID and valid dimensions", () => {
  const submission = { type: "IMAGE_RESIZE", priority: "NORMAL" };
  assert.equal(jobSchema.safeParse({
    ...submission,
    payload: { fileUrl: "https://example.invalid/image.png", width: 100, height: 100 },
  }).success, false);
  assert.ok(jobSchema.safeParse({
    ...submission,
    payload: { uploadId: "b3436ca7-82ac-4e02-aaa1-e90e44cc17ff", width: 100, height: 100 },
  }).success);
});
