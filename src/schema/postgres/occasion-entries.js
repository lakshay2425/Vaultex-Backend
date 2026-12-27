import { pgTable, text, uuid, unique, foreignKey } from "drizzle-orm/pg-core";
import { entityColumns, uuidv7IdCheck } from "./base.js";
import { occasions } from "./occasions.js";
import { transactions } from "./transactions.js";

export const occasionEntries = pgTable(
  "occasion_entries",
  {
    ...entityColumns(),
    userId: text("user_id").notNull(),
    occasionId: uuid("occasion_id").notNull(),
    transactionId: uuid("transaction_id").notNull(),
  },
  (t) => [
    unique("occasion_transaction").on(t.occasionId, t.transactionId),
    foreignKey({
      columns: [t.userId, t.occasionId],
      foreignColumns: [occasions.userId, occasions.id],
    }),
    foreignKey({
      columns: [t.userId, t.transactionId],
      foreignColumns: [transactions.userId, transactions.id],
    }),
    uuidv7IdCheck("occasion_entry_id_uuidv7", t.id),
  ],
);
