import {
  pgTable,
  text,
  uuid,
  bigint,
  index,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, uuidv7IdCheck } from "./base.js";
import { types } from "./enums.js";
import { users } from "./users.js";
import { balances } from "./balances.js";
import { categories } from "./categories.js";

export const suggestedTransactions = pgTable(
  "suggested_transactions",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    balanceId: uuid("balance_id").notNull(),
    categoryId: uuid("category_id").notNull(),
    type: types("type").notNull(),
    defaultAmount: bigint("default_amount", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    index("suggested_user").on(t.userId),
    foreignKey({
      columns: [t.userId, t.balanceId],
      foreignColumns: [balances.userId, balances.id],
    }),
    foreignKey({
      columns: [t.userId, t.categoryId],
      foreignColumns: [categories.userId, categories.id],
    }),
    check("suggested_amount_nonnegative", sql`${t.defaultAmount} >= 0`),
    uuidv7IdCheck("suggested_id_uuidv7", t.id),
  ],
);
