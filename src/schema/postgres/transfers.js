import {
  pgTable,
  uuid,
  text,
  bigint,
  unique,
  foreignKey,
  check,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, uuidv7IdCheck } from "./base.js";
import { users } from "./users.js";
import { balances } from "./balances.js";
import { idempotencyKeys } from "./idempotency-keys.js";

// A transfer is an immutable ledger movement, not income or expense.
// An original and its full reversal both retain their own ledger entries.
export const transfers = pgTable(
  "transfers",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    sourceBalanceId: uuid("source_balance_id").notNull(),
    destinationBalanceId: uuid("destination_balance_id").notNull(),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    idempotencyKeyId: uuid("idempotency_key_id").notNull(),
    idempotencyType: text("idempotency_type").notNull().default("transfer"),
    reversalOfTransferId: uuid("reversal_of_transfer_id"),
  },
  (t) => [
    unique("transfer_user_id").on(t.userId, t.id),
    unique("transfer_idempotency").on(t.idempotencyKeyId),
    unique("transfer_single_reversal").on(t.reversalOfTransferId),
    foreignKey({
      name: "transfer_source_owner_fk",
      columns: [t.userId, t.sourceBalanceId],
      foreignColumns: [balances.userId, balances.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "transfer_destination_owner_fk",
      columns: [t.userId, t.destinationBalanceId],
      foreignColumns: [balances.userId, balances.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "transfer_reversal_owner_fk",
      columns: [t.userId, t.reversalOfTransferId],
      foreignColumns: [t.userId, t.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "transfer_idempotency_owner_type_fk",
      columns: [t.userId, t.idempotencyKeyId, t.idempotencyType],
      foreignColumns: [
        idempotencyKeys.userId,
        idempotencyKeys.id,
        idempotencyKeys.type,
      ],
    }).onDelete("restrict"),
    check(
      "transfer_distinct_balances",
      sql`${t.sourceBalanceId} <> ${t.destinationBalanceId}`,
    ),
    check(
      "transfer_amount_valid",
      sql`${t.amount} > 0 AND ${t.amount} <= 100000000000`,
    ),
    check("transfer_idempotency_type", sql`${t.idempotencyType} = 'transfer'`),
    check(
      "transfer_not_own_reversal",
      sql`${t.reversalOfTransferId} <> ${t.id}`,
    ),
    uuidv7IdCheck("transfer_id_uuidv7", t.id),
    index("transfer_user_created_id").on(
      t.userId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index("transfer_user_source_created_id").on(
      t.userId,
      t.sourceBalanceId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index("transfer_user_destination_created_id").on(
      t.userId,
      t.destinationBalanceId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
  ],
);
