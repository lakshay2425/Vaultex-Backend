import express from "express";
import {
  createBalance,
  getBalances,
  renameBalance,
  deleteBalance,
} from "../controllers/balance.js";

const router = express.Router();

router.get("/", getBalances);
router.post("/", createBalance);
router.patch("/:balanceId", renameBalance);
router.delete("/:balanceId", deleteBalance);

export default router;
