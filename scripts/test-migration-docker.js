// Run only against fresh, local disposable test databases.
import { MongoClient } from 'mongodb';
import assert from 'node:assert/strict';
import { migrateLegacy } from './migrate-mongo-to-postgres.js';
const mongoUri=process.env.MONGO_URI,pgUri=process.env.DATABASE_URL,dbName=process.env.MONGO_DB_NAME;
if(!mongoUri||!pgUri||!dbName?.endsWith('_test')||!new URL(pgUri).pathname.endsWith('_test')||!['localhost','127.0.0.1','[::1]'].includes(new URL(pgUri).hostname)||!['localhost','127.0.0.1','[::1]'].includes(new URL(mongoUri).hostname))throw new Error('Requires local disposable MongoDB/PostgreSQL database names ending in _test');
const client=new MongoClient(mongoUri);
const {db,closeDatabase}=await import('../src/config/postgres.js');
try{
 await client.connect();const source=client.db(dbName);
 const users=source.collection('users'),transactions=source.collection('transactions');
 if(await users.countDocuments()||await transactions.countDocuments())throw new Error('Use an empty MongoDB test database');
 const d=new Date('2026-01-01');
 await users.insertOne({_id:'docker-test-user',name:'Synthetic user',createdAt:d,updatedAt:d});
 await transactions.insertOne({_id:'d'.repeat(24),userId:'docker-test-user',amount:12.34,type:'income',category:'Fixture',idempotencyKey:'docker-test-key',date:d,createdAt:d,updatedAt:d});
 const run=()=>migrateLegacy({sourceUsers:users.find({}),sourceTransactions:transactions.find({}),database:db});
 assert.deepEqual((await run()).inserted,{users:1,transactions:1});
 const second=await run();assert.deepEqual(second.inserted,{users:0,transactions:0});assert.equal(second.perUser[0].postgresNetPaise,'1234');console.log(second);
}finally{await client.close();await closeDatabase();}
