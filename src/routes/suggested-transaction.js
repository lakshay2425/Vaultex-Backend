import express from "express";
import {
  getSuggestedTransactions,
  createSuggestedTransaction,
  updateSuggestedTransaction,
  deleteSuggestedTransaction,
  useSuggestedTransaction,
} from "../controllers/suggested-transaction.js";
import { checkSuggestedTransactionLimit } from "../middleware/suggestedTransactionLimit.js";

const router = express.Router();
router.get("/", getSuggestedTransactions);
router.post("/", checkSuggestedTransactionLimit(), createSuggestedTransaction);
router.patch("/:suggestedTransactionId", updateSuggestedTransaction);
router.delete("/:suggestedTransactionId", deleteSuggestedTransaction);
router.post("/:suggestedTransactionId/use", useSuggestedTransaction);
export default router;
