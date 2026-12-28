import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { eq } from 'drizzle-orm';
import { v4, v7, version, validate } from 'uuid';
import { users,balances,labBalances,labTransactions,categories,transactions,idempotencyKeys,suggestedTransactions,reimbursements,occasions,occasionEntries } from '../src/schema/postgres.js';
import { createUserRepository } from '../src/repositories/user.js';
import { createTransactionRepository } from '../src/repositories/transaction.js';
import { dbOperation } from '../src/utilis/advanceFunctions.js';

test('relational entities generate UUIDv7 IDs, preserve references and have shared timestamps',async()=>{
 const pg=new PGlite();try{
  const database=drizzle(pg);await migrate(database,{migrationsFolder:'./drizzle'});
  const userRepo=createUserRepository({database,runDbOperation:dbOperation});
  const repo=createTransactionRepository({database,runDbOperation:dbOperation});
  const userId='opaque-auth-subject';
  const user=await userRepo.create({_id:userId,name:'Fixture',role:'user',plan:'free'});
  assert.equal(user._id,userId);assert.ok(user.createdAt instanceof Date);assert.ok(user.updatedAt instanceof Date);
  await database.insert(balances).values({userId,key:"online",label:"Online"});
  const [ownedBalance]=await database.select().from(balances).where(eq(balances.userId,userId));
  const created=await repo.create({userId,balanceId:ownedBalance.id,amount:1000,type:'income',date:new Date('2020-01-01'),category:'Salary',idempotencyKey:'request-key-not-a-uuid'});
  const tx=created.transaction;
  assert.equal(tx.idempotencyKey,'request-key-not-a-uuid');
  assert.equal(version(tx._id),7);
  await database.insert(labTransactions).values({userId,category:'Concurrency Lab',amount:100n,type:'income',date:new Date('2020-01-01'),idempotencyKey:'lab-schema-key',payloadHash:'a'.repeat(64)});
  const [balance]=await database.select().from(balances).where(eq(balances.id,tx.balanceId));
  const [category]=await database.select().from(categories).where(eq(categories.id,tx.categoryId));
  const [occasionKey]=await database.insert(idempotencyKeys).values({userId,key:'occasion-key',type:'occasion',hash:'a'.repeat(64)}).returning();
  const [occasion]=await database.insert(occasions).values({userId,occasionName:'Trip',happenedAt:new Date(),idempotencyKeyId:occasionKey.id}).returning();
  const [entry]=await database.insert(occasionEntries).values({userId,occasionId:occasion.id,transactionId:tx._id}).returning();
  const expense=await repo.create({userId,balanceId:balance.id,amount:200,type:'expense',date:new Date('2020-01-01'),categoryId:category.id,idempotencyKey:'expense-fixture'});
  const [reimbursementKey]=await database.insert(idempotencyKeys).values({userId,key:'reimbursement-fixture',type:'reimbursement',hash:'b'.repeat(64)}).returning();
  const [reimbursement]=await database.insert(reimbursements).values({userId,transactionId:expense.transaction._id,balanceId:balance.id,amount:100n,source:'Fixture',idempotencyKeyId:reimbursementKey.id}).returning();
  const [suggested]=await database.insert(suggestedTransactions).values({userId,balanceId:balance.id,categoryId:category.id,type:'income',defaultAmount:100n}).returning();
  assert.equal(entry.transactionId,tx._id);assert.equal(reimbursement.transactionId,expense.transaction._id);
  for(const table of [balances,categories,transactions,labTransactions,idempotencyKeys,suggestedTransactions,reimbursements,occasions,occasionEntries]){
   const rows=await database.select().from(table);assert.ok(rows.length>0);
   for(const row of rows){
    assert.ok(validate(row.id));assert.equal(version(row.id),7);
    assert.ok(row.createdAt instanceof Date);assert.ok(row.updatedAt instanceof Date);
   }
   const [labBalance]=await database.select().from(labBalances).where(eq(labBalances.userId,userId));
   assert.equal(labBalance.balance,1000000n);
   assert.ok(labBalance.createdAt instanceof Date);assert.ok(labBalance.updatedAt instanceof Date);
  }
  const earlier=new Date('2020-01-01');
  await database.update(suggestedTransactions).set({updatedAt:earlier}).where(eq(suggestedTransactions.id,suggested.id));
  const [updated]=await database.update(suggestedTransactions).set({defaultAmount:200n}).where(eq(suggestedTransactions.id,suggested.id)).returning();
  assert.ok(updated.updatedAt.getTime()>earlier.getTime());
  assert.equal(updated.createdAt.getTime(),suggested.createdAt.getTime());
  // Even explicit SQL/Drizzle inserts with a valid UUIDv4 fail the database version check.
  await assert.rejects(database.insert(suggestedTransactions).values({id:v4(),userId,balanceId:balance.id,categoryId:category.id,type:'income'}),e=>e.cause?.code==='23514'||e.code==='23514');
  const invalidVariant=v7().replace(/^(........-....-....-)./,'$1c');
  await assert.rejects(database.insert(suggestedTransactions).values({id:invalidVariant,userId,balanceId:balance.id,categoryId:category.id,type:'income'}),e=>e.cause?.code==='23514'||e.code==='23514');
  const [storedUser]=await database.select().from(users).where(eq(users.id,userId));assert.equal(storedUser.id,userId);
 }finally{await pg.close();}
});

test('reimbursement migration refuses unidentified historical rows before modifying schema',async()=>{
 const {readFileSync}=await import('node:fs');
 const pg=new PGlite();
 try {
  await pg.exec("CREATE TABLE reimbursements (id integer PRIMARY KEY)");
  await pg.exec("INSERT INTO reimbursements(id) VALUES(1)");
  const guard=readFileSync('./drizzle/0004_reimbursement_integrity.sql','utf8').split('--> statement-breakpoint')[0];
  await assert.rejects(pg.exec(guard), /Existing reimbursement rows require an explicit reviewed backfill/);
  const rows=await pg.query("SELECT * FROM reimbursements");
  assert.deepEqual(rows.rows,[{id:1}]);
 } finally { await pg.close(); }
});
