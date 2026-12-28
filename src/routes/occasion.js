import express from "express";
import {
  listOccasions,
  getOccasion,
  availableTransactions,
  createOccasion,
  updateOccasion,
  deleteOccasion,
  addOccasionEntries,
  removeOccasionEntry,
} from "../controllers/occasion.js";

const router = express.Router();
router.get("/", listOccasions);
router.post("/", createOccasion);
router.get("/:occasionId/available-transactions", availableTransactions);
router.get("/:occasionId", getOccasion);
router.patch("/:occasionId", updateOccasion);
router.delete("/:occasionId", deleteOccasion);
router.post("/:occasionId/entries", addOccasionEntries);
router.delete("/:occasionId/entries/:transactionId", removeOccasionEntry);
export default router;
