import { pgTable, text, bigint, unique } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, uuidv7IdCheck } from "./base.js";
import { users } from "./users.js";

export const balances = pgTable(
  "balances",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    key: text("key").notNull(),
    label: text("label").notNull(),
    balance: bigint("balance", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    unique("balance_user_key").on(t.userId, t.key),
    unique("balance_user_id").on(t.userId, t.id),
    uuidv7IdCheck("balance_id_uuidv7", t.id),
  ],
);
