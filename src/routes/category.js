import express from "express";
import {
  createCategory,
  getCategories,
  renameCategory,
  deleteCategory,
} from "../controllers/category.js";

const router = express.Router();
router.get("/", getCategories);
router.post("/", createCategory);
router.patch("/:categoryId", renameCategory);
router.delete("/:categoryId", deleteCategory);

export default router;
