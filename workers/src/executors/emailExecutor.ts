import { Resend } from "resend";
import { PermanentJobError } from "./permanentJobError";

const EMAIL_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;

export async function emailSender(
  jobId: string,
  firstClaimedAt: Date,
  to: string,
  subject: string,
  text: string,
  signal: AbortSignal,
) {
  if (Date.now() - firstClaimedAt.getTime() >= EMAIL_RETRY_WINDOW_MS) {
    throw new PermanentJobError("Email delivery could not be confirmed within the retry window. Review before resending.");
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) throw new PermanentJobError("Email delivery is not configured");

  const resend = new Resend(apiKey);
  const options = {
    idempotencyKey: `job/${jobId}`,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  };
  const result = await resend.emails.send({
    from,
    to,
    subject,
    text,
  }, options);
  if (result.error) {
    if (result.error.statusCode && result.error.statusCode < 500 && ![408, 409, 429].includes(result.error.statusCode)) {
      throw new PermanentJobError(result.error.message);
    }
    throw new Error(result.error.message);
  }
}
