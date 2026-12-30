import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { ipKeyGenerator } from "express-rate-limit";
import { redisClient } from "shared";
import type { Prisma } from "shared";

const quotaKey = "job-queue:email-quota";
const dailyLimits = [2, 50, 10, 2] as const;
const limitMessages = [
  "Your account has reached its daily limit of 2 email jobs.",
  "The demo has reached its shared daily limit of 50 email jobs.",
  "This network has reached its daily limit of 10 email jobs.",
  "This recipient has reached the daily limit of 2 demo emails.",
];

export class EmailJobPolicyError extends Error {
  constructor(readonly status: 429 | 503, message: string) {
    super(message);
  }
}

export function renderDemoEmail({ to, body }: { to: string; body: string }) {
  return {
    to,
    subject: "[Job Queue Demo] Test email",
    body: [
      "Job Queue Demo",
      "This is a test email from the Job Queue portfolio demo.",
      "Message from the demo user:",
      body,
      "If you did not expect this test, you can ignore this email.",
    ].join("\n\n"),
  };
}

const reserveDailyQuota = `
local day = math.floor(tonumber(redis.call('TIME')[1]) / 86400)
if redis.call('HGET', KEYS[1], 'day') ~= tostring(day) then
  redis.call('DEL', KEYS[1])
end
for i = 10, #ARGV do
  local reservation = redis.call('HGET', KEYS[1], ARGV[i])
  if reservation then
    for _, field in ipairs(cjson.decode(reservation)) do
      redis.call('HINCRBY', KEYS[1], field, -1)
    end
    redis.call('HDEL', KEYS[1], ARGV[i])
  end
end
local updates = {'day', day}
local fields = {}
for i = 2, 8, 2 do
  local field = ARGV[i]
  local count = tonumber(redis.call('HGET', KEYS[1], field) or '0')
  if count >= tonumber(ARGV[i + 1]) then return i / 2 end
  fields[#fields + 1] = field
  updates[#updates + 1] = field
  updates[#updates + 1] = count + 1
end
updates[#updates + 1] = ARGV[1]
updates[#updates + 1] = cjson.encode(fields)
redis.call('HSET', KEYS[1], unpack(updates))
redis.call('EXPIREAT', KEYS[1], (day + 1) * 86400)
return 0
`;

export async function reserveEmailJobQuota(
  tx: Prisma.TransactionClient,
  jobId: string,
  userId: string,
  ip: string | undefined,
  recipient: string,
) {
  const unavailable = "Email job limits are temporarily unavailable. Try again later.";
  if (!redisClient || !ip || !isIP(ip)) throw new EmailJobPolicyError(503, unavailable);

  const [userLimit, globalLimit, ipLimit, recipientLimit] = dailyLimits;
  const recipientKey = createHash("sha256").update(recipient.toLowerCase()).digest("hex");
  let result: unknown;
  try {
    const reservedIds = (await redisClient.hkeys(quotaKey))
      .filter(field => field.startsWith("job:"))
      .map(field => field.slice(4));
    const unsent = reservedIds.length ? await tx.job.findMany({
      where: { id: { in: reservedIds }, type: "EMAIL", status: { in: ["DEAD_LETTER", "CANCELLED", "FAILED"] } },
      select: { id: true },
    }) : [];

    // Refund only confirmed terminal jobs. Missing rows can belong to in-flight inserts.
    result = await redisClient.eval(
      reserveDailyQuota, 1, quotaKey, `job:${jobId}`,
      `user:${userId}`, userLimit, "total", globalLimit,
      `ip:${ipKeyGenerator(ip)}`, ipLimit, `recipient:${recipientKey}`, recipientLimit,
      ...unsent.map(job => `job:${job.id}`),
    );
  } catch (error) {
    console.error("Email job quota reservation failed:", error);
    throw new EmailJobPolicyError(503, unavailable);
  }
  if (result === 0) return;
  const message = typeof result === "number" ? limitMessages[result - 1] : undefined;
  if (message) throw new EmailJobPolicyError(429, `${message} Try again after midnight UTC.`);
  throw new EmailJobPolicyError(503, unavailable);
}
