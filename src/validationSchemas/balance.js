import * as z from "zod";

export const createBalanceSchema = z.object({
  label: z.string().trim().min(1).max(50),
  initialAmount: z.number().int().nonnegative().max(100000000000).default(0),
});

export const renameBalanceSchema = createBalanceSchema.pick({ label: true });
