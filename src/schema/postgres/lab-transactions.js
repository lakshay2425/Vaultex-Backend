import {
  bigint,
  check,
  index,
  pgTable,
  text,
  unique,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { LAB_CATEGORIES } from "../../constants/labCategories.js";
import { entityColumns, timestampColumn, uuidv7IdCheck } from "./base.js";
import { types } from "./enums.js";
import { labBalances } from "./lab-balances.js";

const categoryValues = sql.join(
  LAB_CATEGORIES.map((category) =>
    sql.raw(`'${category.replace(/'/g, "''")}'`),
  ),
  sql`, `,
);

export const labTransactions = pgTable(
  "lab_transactions",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => labBalances.userId, { onDelete: "cascade" }),
    category: text("category").notNull(),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    type: types("type").notNull(),
    date: timestampColumn("date").notNull(),
    description: varchar("description", { length: 500 }),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
  },
  (t) => [
    unique("lab_tx_user_idempotency").on(t.userId, t.idempotencyKey),
    check("lab_transaction_category", sql`${t.category} in (${categoryValues})`),
    check("lab_transaction_positive_amount", sql`${t.amount} > 0`),
    check(
      "lab_transaction_payload_hash",
      sql`${t.payloadHash} ~ '^[0-9a-f]{64}$'`,
    ),
    index("lab_tx_user_date").on(t.userId, t.date),
    uuidv7IdCheck("lab_transaction_id_uuidv7", t.id),
  ],
);
