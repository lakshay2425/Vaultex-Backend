import {
  pgTable,
  text,
  uuid,
  unique,
  index,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { entityColumns, timestampColumn, uuidv7IdCheck } from "./base.js";
import { users } from "./users.js";
import { idempotencyKeys } from "./idempotency-keys.js";

export const occasions = pgTable(
  "occasions",
  {
    ...entityColumns(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    occasionName: text("occasion_name").notNull(),
    happenedAt: timestampColumn("happened_at").notNull(),
    description: text("description"),
    idempotencyKeyId: uuid("idempotency_key_id").notNull(),
    idempotencyType: text("idempotency_type").notNull().default("occasion"),
  },
  (t) => [
    unique("occasion_user_id").on(t.userId, t.id),
    unique("occasion_idempotency").on(t.idempotencyKeyId),
    check("occasion_idempotency_type", sql`${t.idempotencyType} = 'occasion'`),
    foreignKey({
      name: "occasion_idempotency_owner_type_fk",
      columns: [t.userId, t.idempotencyKeyId, t.idempotencyType],
      foreignColumns: [
        idempotencyKeys.userId,
        idempotencyKeys.id,
        idempotencyKeys.type,
      ],
    }),
    index("occasion_user_date").on(t.userId, t.happenedAt),
    uuidv7IdCheck("occasion_id_uuidv7", t.id),
  ],
);
