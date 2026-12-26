import { pgTable, text } from 'drizzle-orm/pg-core';
import { timestampColumns } from './base.js';

// Authentication service subject is an opaque string, not a generated UUID.
export const users = pgTable('users', {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    role: text('role').notNull().default('user'),
    plan: text('plan').notNull().default('free'),
    ...timestampColumns(),
});
