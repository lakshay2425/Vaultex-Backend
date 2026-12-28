import {
  pgTable,
  text,
  uuid,
  bigint,
  varchar,
  unique,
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
import { idempotencyKeys } from "./idempotency-keys.js";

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
    description: varchar("description", { length: 500 }),
    idempotencyKeyId: uuid("idempotency_key_id"),
    idempotencyType: text("idempotency_type")
      .notNull()
      .default("suggested_transaction"),
    defaultAmount: bigint("default_amount", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    index("suggested_user").on(t.userId),
    unique("suggested_idempotency").on(t.idempotencyKeyId),
    check(
      "suggested_idempotency_type",
      sql`${t.idempotencyType} = 'suggested_transaction'`,
    ),
    foreignKey({
      name: "suggested_idempotency_owner_type_fk",
      columns: [t.userId, t.idempotencyKeyId, t.idempotencyType],
      foreignColumns: [
        idempotencyKeys.userId,
        idempotencyKeys.id,
        idempotencyKeys.type,
      ],
    }),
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
