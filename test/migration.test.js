import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { migrateLegacy,rupeesToPaise } from '../scripts/migrate-mongo-to-postgres.js';
import { balances,categories,transactions,idempotencyKeys,LEGACY_TRANSACTION_HASH_UNAVAILABLE } from '../src/schema/postgres.js';
import { createTransactionRepository } from '../src/repositories/transaction.js';
import { dbOperation } from '../src/utilis/advanceFunctions.js';
const d=new Date('2026-01-01T00:00:00Z');
const fixture={sourceUsers:[{_id:'legacy-user',name:'Owner',createdAt:d,updatedAt:d},{_id:'empty-user',name:'Empty',createdAt:d,updatedAt:d}],sourceTransactions:[
 {_id:new ObjectId('a'.repeat(24)),userId:'legacy-user',type:'income',amount:12.34,category:'Salary',date:d,createdAt:d,updatedAt:d,idempotencyKey:'one'},
 {_id:new ObjectId('b'.repeat(24)),userId:'legacy-user',type:'expense',amount:1.23,category:'Food',date:d,createdAt:d,updatedAt:d,idempotencyKey:'two'},
 {_id:new ObjectId('c'.repeat(24)),userId:'legacy-user',type:'expense',amount:2.50,category:' fOoD ',date:d,createdAt:d,updatedAt:d,deletedAt:d,idempotencyKey:'three'}
]};
test('legacy migration repeats without duplicates, reconciles users and preserves soft deletes',async()=>{
 const pg=new PGlite();try{
 const database=drizzle(pg);await migrate(database,{migrationsFolder:'./drizzle'});
 assert.equal(rupeesToPaise(12.34),1234n);assert.throws(()=>rupeesToPaise(1.234));
 const first=await migrateLegacy({...fixture,database});assert.deepEqual(first.inserted,{users:2,transactions:3});assert.equal(first.perUser[0].mongoNetPaise,'1111');
 const second=await migrateLegacy({...fixture,database});assert.deepEqual(second.inserted,{users:0,transactions:0});assert.deepEqual(second.mongodb,second.postgresql);
 assert.equal((await database.select().from(balances)).length,2);assert.equal((await database.select().from(categories)).length,2);assert.equal(first.perUser[0].onlineBalance.amountPaise,'1111');assert.equal(first.perUser[1].onlineBalance.amountPaise,'0');assert.deepEqual(first.perUser[0].categories.map(c=>[c.key,c.label]).sort(),[['food','Food'],['salary','Salary']]);assert.equal(first.perUser[0].postgresql.deleted,1);assert.equal(first.perUser[0].postgresql.incomePaise,'1234');assert.equal(first.perUser[0].postgresql.expensePaise,'123');assert.equal((await database.select().from(transactions)).length,3);assert.ok((await database.select().from(idempotencyKeys)).every(k=>k.hash===LEGACY_TRANSACTION_HASH_UNAVAILABLE&&k.type==='transaction'));
 await assert.rejects(migrateLegacy({...fixture,database,sourceTransactions:[{...fixture.sourceTransactions[0],amount:999},...fixture.sourceTransactions.slice(1)]}));
 await assert.rejects(migrateLegacy({...fixture,database,sourceTransactions:[{...fixture.sourceTransactions[0],category:' '},...fixture.sourceTransactions.slice(1)]}));
 await assert.rejects(migrateLegacy({...fixture,database,sourceTransactions:[{...fixture.sourceTransactions[0],amount:1.234},...fixture.sourceTransactions.slice(1)]}));
 const repo=createTransactionRepository({database,runDbOperation:dbOperation});
 assert.equal((await repo.findForUser({userId:'legacy-user'})).length,2);
 const replay=await repo.create({userId:'legacy-user',amount:1234,type:'income',date:d,category:'Salary',idempotencyKey:'one'});assert.equal(replay.errorType,409);assert.equal(replay.code,'LEGACY_IDEMPOTENCY_KEY');assert.ok((await database.select().from(categories)).every(c=>c.idempotencyKeyId===null));assert.equal((await database.select().from(idempotencyKeys)).length,3);
 const newTxn=await repo.create({userId:'legacy-user',amount:100,type:'expense',date:d,category:'Food',idempotencyKey:'fresh'});assert.equal(newTxn.transaction.amount,100);
 assert.equal((await database.select().from(balances)).find(b=>b.userId==='legacy-user').balance,1011n);
 }finally{await pg.close();}
});
