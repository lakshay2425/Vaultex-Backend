import express from "express";
import {
  createTransaction,
  deleteTransaction,
  getUserTransactions,
  updateTransaction,
} from "../controllers/transactions.js";
import { validateTransactionId } from "../middleware/validateTransactionId.js";
import {
  checkBalanceOwnership,
  checkOwnerShip,
} from "../middleware/ownershipMiddleware.js";
import { transactionRepository } from "../repositories/transaction.js";

import { balanceRepository } from "../repositories/balance.js";

const router = express.Router();

router.get("/", getUserTransactions);
router.post(
  "/",
  checkBalanceOwnership({ repository: balanceRepository }),
  createTransaction,
);
router.patch(
  "/:transactionId",
  validateTransactionId({ paramName: "transactionId", type: "params" }),
  checkOwnerShip({ repository: transactionRepository }),
  updateTransaction,
);
router.delete(
  "/:transactionId",
  validateTransactionId({ paramName: "transactionId", type: "params" }),
  checkOwnerShip({ repository: transactionRepository }),
  deleteTransaction,
);

export default router;
