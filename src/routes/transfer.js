import express from "express";
import {
  createTransfer,
  reverseTransfer,
  listTransfers,
} from "../controllers/transfer.js";

const router = express.Router();
router.get("/", listTransfers);
router.post("/", createTransfer);
router.post("/:transferId/reverse", reverseTransfer);

export default router;
