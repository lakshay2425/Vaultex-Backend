import express from "express";
import { createBalance, getBalances } from "../controllers/balance.js";

const router = express.Router();

router.get("/", getBalances);
router.post("/", createBalance);

export default router;
