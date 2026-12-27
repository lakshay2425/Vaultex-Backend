import { check, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";

// Column builders are stateful: every table must receive fresh instances.
export const timestampColumn = (name) =>
  timestamp(name, { withTimezone: true, mode: "date" });

export const timestampColumns = () => ({
  createdAt: timestampColumn("created_at").defaultNow().notNull(),
  updatedAt: timestampColumn("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

// PostgreSQL 16 has no native uuidv7() default. Drizzle generates the IDs in the application.
export const entityColumns = () => ({
  id: uuid("id")
    .primaryKey()
    .$defaultFn(() => uuidv7()),
  ...timestampColumns(),
});

export const uuidv7IdCheck = (name, column) =>
  check(
    name,
    sql`
    substring(${column}::text, 15, 1) = '7'
    AND substring(${column}::text, 20, 1) IN ('8','9','a','b')
`,
  );
