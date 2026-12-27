import express from "express";
import {
  createTransaction,
  deleteLabTransactions,
  deleteTransaction,
  getUserTransactions,
  updateTransaction,
} from "../controllers/transactions.js";
import { validateTransactionId } from "../middleware/validateTransactionId.js";
import { checkOwnerShip } from "../middleware/ownershipMiddleware.js";
import { transactionRepository } from "../repositories/transaction.js";

const router = express.Router();

router.get("/", getUserTransactions);
router.post("/", createTransaction);
router.delete("/lab", deleteLabTransactions);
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
