import { pgEnum } from "drizzle-orm/pg-core";
export const types = pgEnum("transaction_type", ["income", "expense"]);
