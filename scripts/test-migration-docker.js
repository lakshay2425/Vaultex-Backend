// Run only against fresh, local disposable test databases.
import { MongoClient, ObjectId } from 'mongodb';
import assert from 'node:assert/strict';
import { version } from 'uuid';
import { migrateUsers } from './migrate-mongo-to-postgres.js';
import { balances, categories, transactions, idempotencyKeys } from '../src/schema/postgres.js';
const mongoUri = process.env.MONGO_URI, pgUri = process.env.DATABASE_URL, dbName = process.env.MONGO_DB_NAME;
if (!mongoUri || !pgUri || !dbName?.endsWith('_test') || !new URL(pgUri).pathname.endsWith('_test') || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(pgUri).hostname) || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(mongoUri).hostname)) throw new Error('Requires local disposable MongoDB/PostgreSQL database names ending in _test');
const client = new MongoClient(mongoUri);
const { db, closeDatabase } = await import('../src/config/postgres.js');
try {
    await client.connect(); const source = client.db(dbName);
    const users = source.collection('users'), legacyTransactions = source.collection('transactions');
    if (await users.countDocuments() || await legacyTransactions.countDocuments()) throw new Error('Use an empty MongoDB test database');
    const d = new Date('2026-01-01'), objectId = new ObjectId('d'.repeat(24));
    await users.insertMany([{ _id: 'docker-test-user', name: 'Synthetic user', createdAt: d, updatedAt: d }, { _id: objectId, name: 'Second user', createdAt: d, updatedAt: d }]);
    await legacyTransactions.insertOne({ _id: new ObjectId('e'.repeat(24)), userId: 'docker-test-user', amount: 12.34, type: 'income', category: 'Fixture', idempotencyKey: 'docker-test-key', date: d, createdAt: d, updatedAt: d });
    const run = () => migrateUsers({ sourceUsers: users.find({}), database: db });
    const first = await run(); assert.deepEqual(first.inserted, { users: 2, balances: 2 }); assert.ok(first.perUser.every(u => u.onlineBalance.amountPaise === '0' && version(u.onlineBalance.id) === 7));
    const second = await run(); assert.deepEqual(second.inserted, { users: 0, balances: 0 }); assert.equal(second.postgresql.matchedUsers, 2);
    assert.equal((await db.select().from(balances)).length, 2); assert.equal((await db.select().from(transactions)).length, 0); assert.equal((await db.select().from(categories)).length, 0); assert.equal((await db.select().from(idempotencyKeys)).length, 0);
    assert.equal(await legacyTransactions.countDocuments(), 1); console.log(second);
} finally { await client.close(); await closeDatabase(); }
