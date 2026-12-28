import { z } from "zod";
import { balanceIdSchema } from "./transaction.js";

const amount = z.number().int().positive().max(100000000000);
const description = z.preprocess(
  (value) => (value === "" ? null : value),
  z.string().trim().max(500).nullable().optional(),
);
const fields = z
  .object({
    balanceId: balanceIdSchema,
    categoryId: balanceIdSchema,
    type: z.enum(["income", "expense"]),
    defaultAmount: amount,
    description,
  })
  .strict();

export const createSuggestedSchema = z.union([
  fields,
  z.object({ transactionId: balanceIdSchema }).strict(),
]);
export const updateSuggestedSchema = fields
  .partial()
  .strict()
  .refine((data) => Object.keys(data).length > 0, "Provide at least one field");
export const useSuggestedSchema = z
  .object({ amount: amount.optional() })
  .strict();
