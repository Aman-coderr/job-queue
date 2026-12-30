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

test("demo email jobs require consent, a single recipient and a message of at most 500 characters", () => {
  const submission = { type: "EMAIL", priority: "NORMAL" };
  const payload = { to: "recipient@example.com", body: "x".repeat(500), recipientConsent: true };
  const parsed = jobSchema.parse({ ...submission, payload: { ...payload, subject: "Custom subject" } });
  assert.deepEqual(parsed.payload, payload);
  for (const invalid of [
    { recipientConsent: false },
    { recipientConsent: undefined },
    { to: "one@example.com,two@example.com" },
    { to: ["one@example.com", "two@example.com"] },
    { body: "x".repeat(501) },
    { body: " " },
  ]) {
    assert.equal(jobSchema.safeParse({ ...submission, payload: { ...payload, ...invalid } }).success, false);
  }
});
