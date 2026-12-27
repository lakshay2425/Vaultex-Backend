import { bigint, check, pgTable, text } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { timestampColumns } from "./base.js";
import { users } from "./users.js";

export const labBalances = pgTable(
  "lab_balances",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    balance: bigint("balance", { mode: "bigint" })
      .default(sql`1000000`)
      .notNull(),
    ...timestampColumns(),
  },
  (t) => [check("lab_balance_nonnegative", sql`${t.balance} >= 0`)],
);
