import express from "express";
import {
  createLabTransaction,
  deleteAllLabTransactions,
  deleteLabTransaction,
  getLabBalance,
} from "../controllers/lab.js";
import { validateTransactionId } from "../middleware/validateTransactionId.js";
import { rejectLabLockMode } from "../middleware/labLockMode.js";

const router = express.Router();

router.get("/balance", rejectLabLockMode, getLabBalance);
router.post("/transactions", createLabTransaction);
router.delete("/transactions", rejectLabLockMode, deleteAllLabTransactions);
router.delete(
  "/transactions/:labTransactionId",
  rejectLabLockMode,
  validateTransactionId({
    paramName: "labTransactionId",
    type: "params",
  }),
  deleteLabTransaction,
);

export default router;
