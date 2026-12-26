import rateLimit from "express-rate-limit";

const common = {
  windowMs: 60_000,
  standardHeaders: "draft-7" as const,
  legacyHeaders: false,
};

export const authRateLimiter = rateLimit({
  ...common,
  limit: 10,
  message: { message: "Too many attempts, please try again later" },
});

function submissionLimiter(limit: number, resource: string) {
  return rateLimit({
    ...common,
    limit,
    keyGenerator: (req) => req.id!,
    message: { message: `Too many ${resource}, please try again later` },
  });
}

export const jobRateLimiter = submissionLimiter(30, "job submissions");
export const uploadRateLimiter = submissionLimiter(10, "uploads");
export const emailRateLimiter = submissionLimiter(5, "email submissions");
