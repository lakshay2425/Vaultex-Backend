import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { version } from 'uuid';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { eq } from 'drizzle-orm';
import { migrateUsers } from '../scripts/migrate-mongo-to-postgres.js';
import { users,balances,categories,transactions,idempotencyKeys } from '../src/schema/postgres.js';
import { createTransactionRepository } from '../src/repositories/transaction.js';
import { createUserRepository } from '../src/repositories/user.js';
import { dbOperation } from '../src/utilis/advanceFunctions.js';

const d=new Date('2026-01-01T00:00:00Z');
const objectId=new ObjectId('a'.repeat(24));
const sourceUsers=[{_id:'legacy-user',name:'Owner',createdAt:d,updatedAt:d},{_id:objectId,name:'Second',role:'user',plan:'free',createdAt:d,updatedAt:d}];

test('users-only import preserves IDs, creates one zero Online balance and never imports ledger records',async()=>{
 const pg=new PGlite();try{
  const database=drizzle(pg);await migrate(database,{migrationsFolder:'./drizzle'});
  const first=await migrateUsers({sourceUsers,database});
  assert.deepEqual(first.inserted,{users:2,balances:2});assert.equal(first.postgresql.matchedUsers,2);assert.ok(first.perUser.every(u=>version(u.onlineBalance.id)===7));
  assert.ok(first.perUser.every(u=>u.onlineBalance.key==='online'&&u.onlineBalance.label==='Online'&&u.onlineBalance.amountPaise==='0'));
  assert.deepEqual((await database.select().from(users)).map(u=>u.id).sort(),['legacy-user',objectId.toHexString()].sort());
  assert.equal((await database.select().from(balances)).length,2);
  for(const table of [transactions,categories,idempotencyKeys])assert.equal((await database.select().from(table)).length,0);
  const again=await migrateUsers({sourceUsers,database});assert.deepEqual(again.inserted,{users:0,balances:0});
  assert.deepEqual(again.perUser.map(u=>u.onlineBalance.id),first.perUser.map(u=>u.onlineBalance.id));
  // Source inconsistency aborts the whole import, including any rows inserted earlier in this run.
  await assert.rejects(migrateUsers({sourceUsers:[{_id:'rollback-user',name:'Rollback',createdAt:d,updatedAt:d},{...sourceUsers[0],name:'Wrong name'}],database}));
  assert.equal((await database.select().from(users).where(eq(users.id,'rollback-user'))).length,0);
  assert.equal((await database.select().from(balances)).length,2);
  await assert.rejects(migrateUsers({sourceUsers:[sourceUsers[0],sourceUsers[0]],database}));
  await assert.rejects(migrateUsers({sourceUsers:[{_id:'no-time',name:'Missing timestamp'}],database}));
  // Legitimate PostgreSQL activity after initial import must not be reset/deleted by a later rerun.
  const repo=createTransactionRepository({database,runDbOperation:dbOperation});
  const userRepo=createUserRepository({database,runDbOperation:dbOperation});
  await userRepo.create({_id:'new-target-user',name:'New target user',role:'user',plan:'free'});
  const input={userId:'legacy-user',amount:1234,type:'income',date:d,category:'Salary',idempotencyKey:'new-request'};
  const added=await repo.create(input);assert.equal(added.transaction.amount,1234);
  const ledgerBefore=await database.select().from(transactions);
  const categoriesBefore=await database.select().from(categories);
  const keysBefore=await database.select().from(idempotencyKeys);
  const balancesBefore=await database.select().from(balances);
  const afterActivity=await migrateUsers({sourceUsers,database});
  assert.deepEqual(afterActivity.inserted,{users:0,balances:0});assert.equal(afterActivity.postgresql.totalUsers,3);
  assert.equal(afterActivity.perUser[0].onlineBalance.amountPaise,'1234');
  assert.deepEqual(await database.select().from(transactions),ledgerBefore);
  assert.deepEqual(await database.select().from(categories),categoriesBefore);
  assert.deepEqual(await database.select().from(idempotencyKeys),keysBefore);
  assert.deepEqual(await database.select().from(balances),balancesBefore);
  assert.equal((await repo.create(input)).replay,true);
 }finally{await pg.close();}
});
test('existing matching user missing an Online balance receives only a zero balance',async()=>{
 const pg=new PGlite();try{
  const database=drizzle(pg);await migrate(database,{migrationsFolder:'./drizzle'});
  await database.insert(users).values({id:'legacy-user',name:'Owner',role:'user',plan:'free',createdAt:d,updatedAt:d});
  const report=await migrateUsers({sourceUsers:[sourceUsers[0]],database});
  assert.deepEqual(report.inserted,{users:0,balances:1});assert.equal(report.perUser[0].onlineBalance.amountPaise,'0');
 }finally{await pg.close();}
});
