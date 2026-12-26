import { setTimeout } from "node:timers/promises";
import { MAX_DUMMY_DURATION_SECONDS } from "shared";
import { PermanentJobError } from "./permanentJobError";

export async function dummyExecutor(duration: number, failRate: number, signal?: AbortSignal) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_DUMMY_DURATION_SECONDS) {
    throw new PermanentJobError(`Dummy duration must be between 0 and ${MAX_DUMMY_DURATION_SECONDS} seconds`);
  }
  await setTimeout(duration * 1000, undefined, { signal });

  const roll = Math.random();
  if (roll < failRate) {
    throw new Error(`Dummy job failed intentionally (roll: ${roll.toFixed(2)}, failRate: ${failRate})`);
  }
}
