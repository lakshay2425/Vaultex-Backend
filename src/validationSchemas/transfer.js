import { z } from "zod";
import { balanceIdSchema } from "./transaction.js";

export const createTransferSchema = z
  .strictObject({
    sourceBalanceId: balanceIdSchema,
    destinationBalanceId: balanceIdSchema,
    amount: z.number().int().positive().max(100000000000),
  })
  .refine(
    ({ sourceBalanceId, destinationBalanceId }) =>
      sourceBalanceId !== destinationBalanceId,
    "Source and destination balances must be different",
  );

export const reverseTransferSchema = z.strictObject({});

export const transferPageSchema = z.strictObject({
  balanceId: balanceIdSchema.optional(),
  cursor: z.string().min(1).max(512).optional(),
});
