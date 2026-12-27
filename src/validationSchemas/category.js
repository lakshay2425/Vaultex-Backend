import { z } from "zod";

export const categoryLabelSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1)
    .max(50)
    .refine((value) => value.toLowerCase().length <= 50),
});
