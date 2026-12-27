import * as z from "zod";
import { LAB_CATEGORIES } from "../constants/labCategories.js";

export const labTransactionSchema = z.object({
  amount: z
    .number()
    .int("Amount must be integer paise")
    .positive("Amount must be greater than zero")
    .max(100000000000, "Amount exceeds maximum limit"),
  type: z.enum(["income", "expense"]),
  date: z.coerce.date().refine(
    (date) => {
      const now = new Date();
      now.setHours(23, 59, 59, 999);
      return date <= now;
    },
    { message: "Date cannot be in the future" },
  ),
  category: z.enum(LAB_CATEGORIES),
  description: z.preprocess(
    (value) => (value === null || value === "" ? undefined : value),
    z.string().trim().min(1).max(500).optional(),
  ),
});

export const labLockModeSchema = z.enum(["wait", "nowait"]);
