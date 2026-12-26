import express from 'express';
import { createTransaction, deleteLabTransactions, deleteTransaction, getUserTransactions, updateTransaction } from '../controllers/transactions.js';
import { validateTransactionId } from '../middleware/validateTransactionId.js';
import { checkOwnerShip } from '../middleware/ownershipMiddleware.js';
import { transactionRepository } from '../repositories/transaction.js';
import { acquireUserLock } from '../middleware/acquireUserLock.js';

const router = express.Router();

router.get("/", getUserTransactions);
router.post("/", acquireUserLock, createTransaction);
router.delete("/lab", acquireUserLock, deleteLabTransactions);
router.patch(
    "/:transactionId",
    validateTransactionId({ paramName: "transactionId", type: "params" }),
    acquireUserLock,
    checkOwnerShip({ repository: transactionRepository, fieldToCheck: "userId" }),
    updateTransaction
);
router.delete(
    "/:transactionId",
    validateTransactionId({ paramName: "transactionId", type: "params" }),
    acquireUserLock,
    checkOwnerShip({ repository: transactionRepository, fieldToCheck: "userId" }),
    deleteTransaction
);

export default router;
