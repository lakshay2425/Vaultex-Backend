import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { eq } from 'drizzle-orm';
import { migrateUsers } from '../scripts/migrate-mongo-to-postgres.js';
import { users,balances,labBalances } from '../src/schema/postgres.js';

const d=new Date('2026-01-01T00:00:00Z');
const objectId=new ObjectId('a'.repeat(24));
const sourceUsers=[{_id:'legacy-user',name:'Owner',createdAt:d,updatedAt:d},{_id:objectId,name:'Second',role:'user',plan:'free',createdAt:d,updatedAt:d}];

test('users-only import preserves IDs and creates one zero Online balance per user',async()=>{
 const pg=new PGlite();try{
  const database=drizzle(pg);await migrate(database,{migrationsFolder:'./drizzle'});
  const report=await migrateUsers({sourceUsers,database});
  const expectedIds=['legacy-user',objectId.toHexString()].sort();
  const storedUsers=await database.select().from(users);
  const onlineBalances=await database.select().from(balances);
  assert.deepEqual(report.inserted,{users:2,balances:2,labBalances:2});
  assert.deepEqual(storedUsers.map(user=>user.id).sort(),expectedIds);
  assert.equal(onlineBalances.length,sourceUsers.length);
  assert.deepEqual(onlineBalances.map(balance=>balance.userId).sort(),expectedIds);
  assert.ok(onlineBalances.every(balance=>balance.key==='online'&&balance.label==='Online'&&balance.balance===0n));
  const storedLabBalances=await database.select().from(labBalances);
  assert.equal(storedLabBalances.length,sourceUsers.length);
  assert.deepEqual(storedLabBalances.map(balance=>balance.userId).sort(),expectedIds);
  assert.ok(storedLabBalances.every(balance=>balance.balance===1000000n));
 }finally{await pg.close();}
});
test('existing matching user missing balances receives Online and lab balances',async()=>{
 const pg=new PGlite();try{
  const database=drizzle(pg);await migrate(database,{migrationsFolder:'./drizzle'});
  await database.insert(users).values({id:'legacy-user',name:'Owner',role:'user',plan:'free',createdAt:d,updatedAt:d});
  const report=await migrateUsers({sourceUsers:[sourceUsers[0]],database});
  assert.deepEqual(report.inserted,{users:0,balances:1,labBalances:1});assert.equal(report.perUser[0].onlineBalance.amountPaise,'0');
  assert.equal(report.perUser[0].labBalance.amountPaise,'1000000');
 }finally{await pg.close();}
});
