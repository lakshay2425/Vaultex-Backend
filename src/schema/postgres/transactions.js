import {
  pgTable,
  text,
  varchar,
  uuid,
  bigint,
  unique,
  check,
  index,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, timestampColumn, uuidv7IdCheck } from "./base.js";
import { types } from "./enums.js";
import { users } from "./users.js";
import { balances } from "./balances.js";
import { categories } from "./categories.js";
import { idempotencyKeys } from "./idempotency-keys.js";

export const transactions = pgTable(
  "transactions",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    balanceId: uuid("balance_id").notNull().references(() => balances.id),
    categoryId: uuid("category_id").notNull().references(() => categories.id),
    idempotencyKeyId: uuid("idempotency_key_id").notNull().references(() => idempotencyKeys.id),
    idempotencyType: text("idempotency_type").notNull().default("transaction"),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    type: types("type").notNull(),
    date: timestampColumn("date").notNull(),
    description: varchar("description", { length: 500 }),
    deletedAt: timestampColumn("deleted_at"),
  },
  (t) => [
    unique("txn_user_id").on(t.userId, t.id),
    unique("txn_idempotency").on(t.idempotencyKeyId),
    foreignKey({
      columns: [t.userId, t.balanceId],
      foreignColumns: [balances.userId, balances.id],
    }),
    foreignKey({
      columns: [t.userId, t.categoryId],
      foreignColumns: [categories.userId, categories.id],
    }),
    foreignKey({
      name: "txn_idempotency_owner_type_fk",
      columns: [t.userId, t.idempotencyKeyId, t.idempotencyType],
      foreignColumns: [
        idempotencyKeys.userId,
        idempotencyKeys.id,
        idempotencyKeys.type,
      ],
    }),
    check("txn_idempotency_type", sql`${t.idempotencyType} = 'transaction'`),
    check("transaction_positive_amount", sql`${t.amount} > 0`),
    index("txn_balance_deleted_date").on(t.balanceId, t.deletedAt, t.date),
    index("txn_user_deleted_date").on(t.userId, t.deletedAt, t.date),
    index("txn_category").on(t.categoryId),
    index("txn_user_active_date_id").on(t.userId, t.date.desc(), t.id.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    index("txn_user_balance_active_date_id").on(t.userId, t.balanceId, t.date.desc(), t.id.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    uuidv7IdCheck("transaction_id_uuidv7", t.id),
  ],
);
