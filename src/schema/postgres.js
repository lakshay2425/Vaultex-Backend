import { pgTable, pgEnum, text, uuid, bigint, timestamp, unique, index, foreignKey, check, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
const stamp = n => timestamp(n, {withTimezone:true,mode:'date'});
const money = n => bigint(n,{mode:'bigint'});
export const LEGACY_TRANSACTION_HASH_UNAVAILABLE='LEGACY_TRANSACTION_HASH_UNAVAILABLE';
export const types=pgEnum('transaction_type',['income','expense']);
export const users=pgTable('users',{
 id:text('id').primaryKey(), name:text('name').notNull(),role:text('role').notNull().default('user'),plan:text('plan').notNull().default('free'),createdAt:stamp('created_at').defaultNow().notNull(),updatedAt:stamp('updated_at').defaultNow().notNull()
});
export const balances=pgTable('balances',{
 id:uuid('id').defaultRandom().primaryKey(), userId:text('user_id').notNull().references(()=>users.id),key:text('key').notNull(),label:text('label').notNull(),balance:money('balance').default(sql`0`).notNull()
},t=>[unique('balance_user_key').on(t.userId,t.key),unique('balance_user_id').on(t.userId,t.id)]);
export const categories=pgTable('categories',{
 id:uuid('id').defaultRandom().primaryKey(),userId:text('user_id').notNull().references(()=>users.id),key:text('key').notNull(),label:varchar('label',{length:50}).notNull(),idempotencyKeyId:uuid('idempotency_key_id'),idempotencyType:text('idempotency_type').notNull().default('category')
},t=>[unique('category_user_key').on(t.userId,t.key),unique('category_user_id').on(t.userId,t.id),unique('category_idempotency').on(t.idempotencyKeyId),check('category_idempotency_type',sql`${t.idempotencyType} = 'category'`),foreignKey({name:'category_idempotency_owner_type_fk',columns:[t.userId,t.idempotencyKeyId,t.idempotencyType],foreignColumns:[idempotencyKeys.userId,idempotencyKeys.id,idempotencyKeys.type]})]);
export const idempotencyKeys=pgTable('idempotency_keys',{
 id:uuid('id').defaultRandom().primaryKey(),userId:text('user_id').notNull().references(()=>users.id),key:varchar('key',{length:255}).notNull(),type:text('type').notNull(),hash:text('hash').notNull()
},t=>[unique('idem_user_type_key').on(t.userId,t.type,t.key),unique('idem_user_id_type').on(t.userId,t.id,t.type),check('idem_hash_valid',sql`(${t.hash} ~ '^[0-9a-f]{64}$' OR (${t.hash} = 'LEGACY_TRANSACTION_HASH_UNAVAILABLE' AND ${t.type} = 'transaction'))`)]);
export const transactions=pgTable('transactions',{
 id:text('id').primaryKey(),userId:text('user_id').notNull().references(()=>users.id),balanceId:uuid('balance_id').notNull(),categoryId:uuid('category_id').notNull(),idempotencyKeyId:uuid('idempotency_key_id').notNull(),idempotencyType:text('idempotency_type').notNull().default('transaction'),amount:money('amount').notNull(),type:types('type').notNull(),date:stamp('date').notNull(),description:varchar('description',{length:500}),deletedAt:stamp('deleted_at'),createdAt:stamp('created_at').defaultNow().notNull(),updatedAt:stamp('updated_at').defaultNow().notNull(),
},t=>[unique('txn_user_id').on(t.userId,t.id),unique('txn_idempotency').on(t.idempotencyKeyId),
 foreignKey({columns:[t.userId,t.balanceId],foreignColumns:[balances.userId,balances.id]}),foreignKey({columns:[t.userId,t.categoryId],foreignColumns:[categories.userId,categories.id]}),foreignKey({name:'txn_idempotency_owner_type_fk',columns:[t.userId,t.idempotencyKeyId,t.idempotencyType],foreignColumns:[idempotencyKeys.userId,idempotencyKeys.id,idempotencyKeys.type]}),check('txn_idempotency_type',sql`${t.idempotencyType} = 'transaction'`),
 check('transaction_positive_amount',sql`${t.amount} > 0`),index('txn_balance_deleted_date').on(t.balanceId,t.deletedAt,t.date),index('txn_user_deleted_date').on(t.userId,t.deletedAt,t.date),index('txn_category').on(t.categoryId)]);
export const suggestedTransactions=pgTable('suggested_transactions',{
 id:uuid('id').defaultRandom().primaryKey(),userId:text('user_id').notNull().references(()=>users.id),balanceId:uuid('balance_id').notNull(),categoryId:uuid('category_id').notNull(),type:types('type').notNull(),defaultAmount:money('default_amount').default(sql`0`).notNull()
},t=>[index('suggested_user').on(t.userId),foreignKey({columns:[t.userId,t.balanceId],foreignColumns:[balances.userId,balances.id]}),foreignKey({columns:[t.userId,t.categoryId],foreignColumns:[categories.userId,categories.id]}),check('suggested_amount_nonnegative',sql`${t.defaultAmount} >= 0`)]);
export const reimbursements=pgTable('reimbursements',{
 id:uuid('id').defaultRandom().primaryKey(),transactionId:text('transaction_id').notNull().references(()=>transactions.id),amount:money('amount').notNull(),source:text('source').notNull()
},t=>[index('reimbursement_transaction').on(t.transactionId),check('reimbursement_positive',sql`${t.amount} > 0`)]);
export const occasions=pgTable('occasions',{
 id:uuid('id').defaultRandom().primaryKey(),userId:text('user_id').notNull().references(()=>users.id),occasionName:text('occasion_name').notNull(),happenedAt:stamp('happened_at').notNull(),description:text('description'),idempotencyKeyId:uuid('idempotency_key_id').notNull(),idempotencyType:text('idempotency_type').notNull().default('occasion')
},t=>[unique('occasion_user_id').on(t.userId,t.id),unique('occasion_idempotency').on(t.idempotencyKeyId),check('occasion_idempotency_type',sql`${t.idempotencyType} = 'occasion'`),foreignKey({name:'occasion_idempotency_owner_type_fk',columns:[t.userId,t.idempotencyKeyId,t.idempotencyType],foreignColumns:[idempotencyKeys.userId,idempotencyKeys.id,idempotencyKeys.type]}),index('occasion_user_date').on(t.userId,t.happenedAt)]);
export const occasionEntries=pgTable('occasion_entries',{
 id:uuid('id').defaultRandom().primaryKey(),userId:text('user_id').notNull(),occasionId:uuid('occasion_id').notNull(),transactionId:text('transaction_id').notNull()
},t=>[unique('occasion_transaction').on(t.occasionId,t.transactionId),foreignKey({columns:[t.userId,t.occasionId],foreignColumns:[occasions.userId,occasions.id]}),foreignKey({columns:[t.userId,t.transactionId],foreignColumns:[transactions.userId,transactions.id]})]);