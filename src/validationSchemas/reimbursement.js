import { z } from "zod";
import { balanceIdSchema } from "./transaction.js";

const fields = z
  .object({
    balanceId: balanceIdSchema,
    amount: z.number().int().positive().max(100000000000),
    source: z.string().trim().min(1).max(100),
  })
  .strict();
export const createReimbursementSchema = fields;
export const updateReimbursementSchema = fields
  .partial()
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "Provide at least one field",
  );
