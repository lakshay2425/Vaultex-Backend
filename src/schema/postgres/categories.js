import {
  pgTable,
  boolean,
  uniqueIndex,
  text,
  varchar,
  uuid,
  unique,
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, uuidv7IdCheck } from "./base.js";
import { users } from "./users.js";
import { idempotencyKeys } from "./idempotency-keys.js";

export const categories = pgTable(
  "categories",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    key: text("key").notNull(),
    label: varchar("label", { length: 50 }).notNull(),
    isInitialAmount: boolean("is_initial_amount").notNull().default(false),
    idempotencyKeyId: uuid("idempotency_key_id"),
    idempotencyType: text("idempotency_type").notNull().default("category"),
  },
  (t) => [
    unique("category_user_key").on(t.userId, t.key),
    uniqueIndex("category_user_initial_amount")
      .on(t.userId)
      .where(sql`${t.isInitialAmount} = true`),
    unique("category_user_id").on(t.userId, t.id),
    unique("category_idempotency").on(t.idempotencyKeyId),
    check("category_idempotency_type", sql`${t.idempotencyType} = 'category'`),
    foreignKey({
      name: "category_idempotency_owner_type_fk",
      columns: [t.userId, t.idempotencyKeyId, t.idempotencyType],
      foreignColumns: [
        idempotencyKeys.userId,
        idempotencyKeys.id,
        idempotencyKeys.type,
      ],
    }),
    uuidv7IdCheck("category_id_uuidv7", t.id),
  ],
);
