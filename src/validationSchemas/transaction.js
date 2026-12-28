import { z } from "zod";

export const balanceIdSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    "Invalid balance ID",
  )
  .transform((id) => id.toLowerCase());

const transactionFields = z.object({
  balanceId: balanceIdSchema,

  amount: z
    .number()
    .int("Amount must be integer paise")
    .positive("Amount must be greater than zero")
    .max(100000000000, "Amount exceeds maximum limit"),

  type: z.enum(["income", "expense"]),

  date: z.coerce.date().refine(
    (date) => {
      const now = new Date();
      now.setHours(23, 59, 59, 999); // allow any time on today's date
      return date <= now;
    },
    { message: "Date cannot be in the future" },
  ),
  category: z
    .string()
    .trim()
    .min(1, "Category is required")
    .max(50, "Category name is too long")
    .optional(),
  categoryId: balanceIdSchema.optional(),

  description: z.preprocess(
    (val) => (val === null || val === "" ? undefined : val),
    z
      .string()
      .trim()
      .min(1, "Description cannot be empty")
      .max(500, "Description is too long")
      .optional(),
  ),
});

export const transactionSchema = transactionFields.extend({
  saveAsSuggested: z.boolean().optional(),
  occasionIds: z.array(balanceIdSchema).max(100).transform((ids) => [...new Set(ids)].sort()).optional(),
}).refine(
  (value) => Boolean(value.categoryId) !== Boolean(value.category),
  "Provide exactly one of categoryId or category",
);

export const updateTransactionSchema = transactionFields
  .partial()
  .omit({
    type: true,
    date: true,
    balanceId: true,
  })
  .refine(
    (value) => !(value.categoryId && value.category),
    "Provide only one category selector",
  );

export const getTransactionsQuerySchema = z.object({
  type: z.enum(["income", "expense"]).optional(),
  category: z.string().trim().min(1).optional(),
});

export const idempotencyHeaderSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(255),
});
