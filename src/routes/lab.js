import express from "express";
import {
  createLabTransaction,
  deleteAllLabTransactions,
  deleteLabTransaction,
  getLabBalance,
} from "../controllers/lab.js";
import { validateTransactionId } from "../middleware/validateTransactionId.js";

const router = express.Router();

router.get("/balance", getLabBalance);
router.post("/transactions", createLabTransaction);
router.delete("/transactions", rejectLabLockMode, deleteAllLabTransactions);
router.delete(
  "/transactions/:labTransactionId",
  validateTransactionId({
    paramName: "labTransactionId",
    type: "params",
  }),
  deleteLabTransaction,
);

export default router;
