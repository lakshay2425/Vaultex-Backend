import {
  pgTable,
  uuid,
  text,
  bigint,
  index,
  check,
  unique,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, timestampColumn, uuidv7IdCheck } from "./base.js";
import { transactions } from "./transactions.js";
import { users } from "./users.js";
import { balances } from "./balances.js";
import { idempotencyKeys } from "./idempotency-keys.js";

export const reimbursements = pgTable(
  "reimbursements",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id),
    balanceId: uuid("balance_id").notNull(),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    source: text("source").notNull(),
    deletedAt: timestampColumn("deleted_at"),
    idempotencyKeyId: uuid("idempotency_key_id").notNull(),
    idempotencyType: text("idempotency_type")
      .notNull()
      .default("reimbursement"),
  },
  (t) => [
    index("reimbursement_transaction").on(t.transactionId),
    index("reimbursement_user_transaction_active").on(
      t.userId,
      t.transactionId,
      t.deletedAt,
    ),
    index("reimbursement_user_balance").on(t.userId, t.balanceId),
    unique("reimbursement_idempotency").on(t.idempotencyKeyId),
    foreignKey({
      name: "reimbursement_transaction_owner_fk",
      columns: [t.userId, t.transactionId],
      foreignColumns: [transactions.userId, transactions.id],
    }),
    foreignKey({
      name: "reimbursement_balance_owner_fk",
      columns: [t.userId, t.balanceId],
      foreignColumns: [balances.userId, balances.id],
    }),
    foreignKey({
      name: "reimbursement_idempotency_owner_type_fk",
      columns: [t.userId, t.idempotencyKeyId, t.idempotencyType],
      foreignColumns: [
        idempotencyKeys.userId,
        idempotencyKeys.id,
        idempotencyKeys.type,
      ],
    }),
    check(
      "reimbursement_idempotency_type",
      sql`${t.idempotencyType} = 'reimbursement'`,
    ),
    check("reimbursement_positive", sql`${t.amount} > 0`),
    uuidv7IdCheck("reimbursement_id_uuidv7", t.id),
  ],
);
