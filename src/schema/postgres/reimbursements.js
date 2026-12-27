import { pgTable, uuid, text, bigint, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, uuidv7IdCheck } from "./base.js";
import { transactions } from "./transactions.js";

export const reimbursements = pgTable(
  "reimbursements",
  {
    ...entityColumns(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    source: text("source").notNull(),
  },
  (t) => [
    index("reimbursement_transaction").on(t.transactionId),
    check("reimbursement_positive", sql`${t.amount} > 0`),
    uuidv7IdCheck("reimbursement_id_uuidv7", t.id),
  ],
);
