import rateLimit from "express-rate-limit";
import createHttpError from "http-errors";
import { createApiError } from "../utilis/apiError.js";

export const userRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  skipFailedRequests: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    return req.user?.userId;
  },
  
  handler: (req, res, next) => {
    return next(
      createHttpError(429, "Too many requests. Please try again later."),
    );
  },
});

// Separate budget: lab failures (including lock/insufficient-funds conflicts)
// and idempotent replays are still attempts and must consume quota.
export const labRateLimiter = rateLimit({
  windowMs: 2 * 60 * 60 * 1000,
  limit: 80,
  standardHeaders: "draft-6",
  legacyHeaders: false,
  skipFailedRequests: false,
  skipSuccessfulRequests: false,
  keyGenerator: (req) => req.user.userId,

  handler: (_req, _res, next) =>
    next(
      createApiError(
        429,
        "Lab request limit exceeded. Please try again later.",
        "LAB_RATE_LIMIT_EXCEEDED",
      ),
    ),
});
