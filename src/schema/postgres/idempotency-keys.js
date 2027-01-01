import { pgTable, text, varchar, unique, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, uuidv7IdCheck } from "./base.js";
import { users } from "./users.js";

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    key: varchar("key", { length: 255 }).notNull(),
    type: text("type").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [
    unique("idem_user_type_key").on(t.userId, t.type, t.key),
    unique("idem_user_id_type").on(t.userId, t.id, t.type),
    check("idem_hash_valid", sql`${t.hash} ~ '^[0-9a-f]{64}$'`),
    uuidv7IdCheck("idem_id_uuidv7", t.id),
  ],
);
