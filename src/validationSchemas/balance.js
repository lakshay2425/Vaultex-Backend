import * as z from "zod";

export const createBalanceSchema = z.object({
  label: z.string().trim().min(1).max(50),
});
