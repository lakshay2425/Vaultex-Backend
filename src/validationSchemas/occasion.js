import { z } from "zod";
import { balanceIdSchema } from "./transaction.js";

const fields = z
  .object({
    occasionName: z.string().trim().min(1).max(100),
    happenedAt: z
      .union([z.iso.date(), z.iso.datetime({ offset: true })])
      .transform((value) => new Date(value)),
    description: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? null : value,
      z.string().trim().max(500).nullable().optional(),
    ),
  })
  .strict();
export const createOccasionSchema = fields;
export const updateOccasionSchema = fields
  .partial()
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "Provide at least one field",
  );
export const occasionEntriesSchema = z
  .object({
    transactionIds: z.array(balanceIdSchema).min(1).max(100),
  })
  .strict()
  .transform(({ transactionIds }) => ({
    transactionIds: [...new Set(transactionIds)].sort(),
  }));
const pageSize = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .refine((value) => value >= 1 && value <= 50);
export const occasionPageSchema = z.object({
  limit: pageSize.optional().default(20),
  cursor: balanceIdSchema.optional(),
});
export const availableTransactionsPageSchema = occasionPageSchema.extend({
  query: z.string().trim().max(200).optional(),
});
