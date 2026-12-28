import express from "express";
import {
  createTransaction,
  deleteTransaction,
  getUserTransactions,
  updateTransaction,
} from "../controllers/transactions.js";
import { listReimbursements, createReimbursement, updateReimbursement, deleteReimbursement } from "../controllers/reimbursement.js";
import { validateTransactionId } from "../middleware/validateTransactionId.js";
import {
  checkBalanceOwnership,
  checkOwnerShip,
} from "../middleware/ownershipMiddleware.js";
import { transactionRepository } from "../repositories/transaction.js";

import { checkSuggestedTransactionLimit } from "../middleware/suggestedTransactionLimit.js";
import { balanceRepository } from "../repositories/balance.js";

const router = express.Router();

router.get("/", getUserTransactions);
router.get("/:transactionId/reimbursements", listReimbursements);
router.post("/:transactionId/reimbursements", createReimbursement);
router.patch("/:transactionId/reimbursements/:reimbursementId", updateReimbursement);
router.delete("/:transactionId/reimbursements/:reimbursementId", deleteReimbursement);
router.post(
  "/",
  checkBalanceOwnership({ repository: balanceRepository }),
  checkSuggestedTransactionLimit({ onTransaction: true }),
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
