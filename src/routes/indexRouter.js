import express from "express";
const router = express.Router();
import { requirePaiseContract } from "../middleware/moneyUnit.js";
import userRouter from "./user.js";
import { optionalAuth } from "../middleware/authMiddleware.js";
import analyticsRouter from "./analytics.js";
import transactionRouter from "./transaction.js";
import transferRouter from "./transfer.js";
import balanceRouter from "./balance.js";
import categoryRouter from "./category.js";
import suggestedTransactionRouter from "./suggested-transaction.js";
import occasionRouter from "./occasion.js";
import labRouter from "./lab.js";
import { labRateLimiter, userRateLimiter } from "../middleware/rateLimiter.js";

router.use("/users", userRouter);
router.use(
  "/balances",
  requirePaiseContract,
  optionalAuth,
  userRateLimiter,
  balanceRouter,
);
router.use(
  "/categories",
  requirePaiseContract,
  optionalAuth,
  userRateLimiter,
  categoryRouter,
);
router.use(
  "/labs",
  requirePaiseContract,
  optionalAuth,
  labRateLimiter,
  labRouter,
);
router.use(
  "/analytics",
  requirePaiseContract,
  optionalAuth,
  userRateLimiter,
  analyticsRouter,
);
router.use(
  "/suggested-transactions",
  requirePaiseContract,
  optionalAuth,
  userRateLimiter,
  suggestedTransactionRouter,
);
router.use(
  "/occasions",
  requirePaiseContract,
  optionalAuth,
  userRateLimiter,
  occasionRouter,
);
router.use(
  "/transactions",
  requirePaiseContract,
  optionalAuth,
  userRateLimiter,
  transactionRouter,
);

router.use(
  "/transfers",
  requirePaiseContract,
  optionalAuth,
  userRateLimiter,
  transferRouter,
);

export default router;
