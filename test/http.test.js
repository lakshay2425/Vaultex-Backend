import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { v4, v7, validate, version } from 'uuid';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { eq,and,sql } from 'drizzle-orm';
import { transactions,categories,idempotencyKeys,balances } from '../src/schema/postgres.js';
import { migrateUsers } from '../scripts/migrate-mongo-to-postgres.js';

test('development HTTP API contract, access boundaries, persistence and rate limiting',async t=>{
 // No production URL or auth service may be reached. The actual app imports this in-memory DB and a synthetic verifier.
 Object.assign(process.env,{NODE_ENV:'development',BYPASS_AUTH:'false',AUTH_URL:'http://127.0.0.1:3001',FRONTEND_URL:'http://127.0.0.1:5173',DATABASE_URL:'postgresql://unused:unused@127.0.0.1:1/vaultex_test'});
 const pg=new PGlite();const database=drizzle(pg);
 let server,base;
 try{
 await migrate(database,{migrationsFolder:'./drizzle'});
 // Import modules using the same resolved URLs as the app; only the database and JWT verifier are substituted.
 mock.module(new URL('../src/config/postgres.js',import.meta.url).href,{namedExports:{db:database,connectToDatabase:async()=>{},closeDatabase:()=>pg.close()}});
 mock.module(new URL('../src/utilis/jwt.js',import.meta.url).href,{namedExports:{verifyToken:async token=>{
   if(token==='expired')throw new jwt.TokenExpiredError('expired',new Date());
   if(token==='no-sub')return {};
   if(!['alice','bob','limited','migrated','unregistered'].includes(token))throw new jwt.JsonWebTokenError('invalid');
   return {sub:token,userInfo:{userEmail:token+'@example.test'}};
 }}});
 const {default:app}=await import('../app.js');
 const {balanceCache}=await import('../src/controllers/transactions.js');
 server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));base='http://127.0.0.1:'+server.address().port;
 const request=async(method,path,{user,unit='paise',key,body}={})=>{
  const headers={...(user?{cookie:'token='+user}:{}),...(unit?{'X-Vaultex-Money-Unit':unit}:{}),...(key?{'X-Idempotency-Key':key}:{}),...(body!==undefined?{'content-type':'application/json'}:{})};
  const response=await fetch(base+path,{method,headers,...(body!==undefined?{body:JSON.stringify(body)}:{})});const type=response.headers.get('content-type')??'';const payload=type.includes('json')?await response.json():await response.text();return {status:response.status,headers:response.headers,body:payload};
 };
 const get=(path,opts)=>request('GET',path,opts);
 const post=(path,opts)=>request('POST',path,opts);
 const patch=(path,opts)=>request('PATCH',path,opts);
 const del=(path,opts)=>request('DELETE',path,opts);
 const date='2025-01-01T00:00:00.000Z';
 const transaction=(overrides={})=>({amount:10000,type:'income',date,category:'Salary',...overrides});
 const create=(user,key,data)=>post('/api/transactions',{user,key,body:transaction(data)});
 await t.test('health, development Swagger UI/OpenAPI JSON and money handshake',async()=>{
  const health=await get('/health',{unit:null});assert.equal(health.status,200);assert.equal(health.body.moneyUnit,'paise');assert.equal(health.headers.get('x-vaultex-money-unit'),'paise');
  const ui=await get('/api-docs/');assert.equal(ui.status,200);assert.match(ui.body,/Swagger UI/i);
  assert.equal((await get('/api-docs/swagger-ui.css')).status,200);
  const spec=await get('/api-docs/openapi.json');assert.equal(spec.status,200);assert.equal(spec.body.openapi,'3.0.3');
  assert.deepEqual(Object.keys(spec.body.paths).sort(),['/health','/api/users/check','/api/users/profile','/api/transactions','/api/transactions/{transactionId}','/api/transactions/lab','/api/analytics'].sort());
  assert.equal(spec.body.paths['/api/transactions'].post.parameters[0].name,'X-Vaultex-Money-Unit');
  assert.equal((await get('/api/transactions',{user:'alice',unit:null})).status,409);
  assert.equal((await get('/api/analytics',{user:'alice',unit:'rupees'})).body.code,'MONEY_UNIT_UPDATE_REQUIRED');
  const rejected=await post('/api/transactions',{user:'alice',unit:null,key:'old-client',body:transaction()});assert.equal(rejected.status,409);
  assert.equal((await database.select().from(transactions)).length,0);
 });
 await t.test('users-only migrated profile has a zero ledger and uses normal idempotency for new transactions',async()=>{
  const d=new Date(date);
  const sourceUsers=[{_id:'migrated',name:'Migrated profile',role:'user',plan:'free',createdAt:d,updatedAt:d}];
  const imported=await migrateUsers({database,sourceUsers});assert.deepEqual(imported.inserted,{users:1,balances:1});
  const profile=await get('/api/users/check',{user:'migrated'});assert.equal(profile.status,200);assert.equal(profile.body.exists,true);assert.equal(profile.body.user._id,'migrated');assert.equal(profile.body.user.name,'Migrated profile');
  const list=await get('/api/transactions',{user:'migrated'});assert.equal(list.status,200);assert.deepEqual(list.body.transactions,[]);
  const zero=await get('/api/analytics',{user:'migrated'});assert.equal(zero.status,200);assert.deepEqual(zero.body.totals,{totalIncome:0,totalExpense:0,count:0});assert.deepEqual(zero.body.categoryBreakdown,[]);
  const [online]=await database.select().from(balances).where(eq(balances.userId,'migrated'));assert.equal(online.key,'online');assert.equal(online.balance,0n);
  assert.equal((await database.select().from(idempotencyKeys)).length,0);
  const first=await create('migrated','new-key',{amount:1234});assert.equal(first.status,201);assert.equal(first.body.transactionData.amount,1234);assert.ok(validate(first.body.transactionID));assert.equal(version(first.body.transactionID),7);
  const keys=await database.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.userId,'migrated'),eq(idempotencyKeys.key,'new-key')));
  assert.deepEqual(keys.map(k=>k.type).sort(),['category','transaction']);assert.ok(keys.every(k=>/^[a-f0-9]{64}$/.test(k.hash)));
  const replay=await create('migrated','new-key',{amount:1234});assert.equal(replay.status,200);assert.equal(replay.headers.get('idempotency-replay'),'true');assert.equal(replay.body.transactionID,first.body.transactionID);
  const conflict=await create('migrated','new-key',{amount:999});assert.equal(conflict.status,409);
  const repeated=await migrateUsers({database,sourceUsers});assert.deepEqual(repeated.inserted,{users:0,balances:0});
  assert.equal(repeated.perUser[0].onlineBalance.id,online.id);assert.equal(repeated.perUser[0].onlineBalance.amountPaise,'1234');
  assert.equal((await get('/api/transactions',{user:'migrated'})).body.transactions.length,1);
 });
 await t.test('not logged in, invalid/expired tokens, missing subject and own user profile',async()=>{
  for(const path of ['/api/users/check','/api/transactions','/api/analytics'])assert.equal((await get(path)).status,400);
  for(const token of ['invalid','expired','no-sub'])assert.equal((await get('/api/transactions',{user:token})).status,401);
  assert.equal((await post('/api/users/profile',{user:'alice',body:{name:' '}})).status,400);
  assert.equal((await get('/api/users/check',{user:'alice'})).body.exists,false);
  for(const user of ['alice','bob']){
   const response=await post('/api/users/profile',{user,body:{name:user}});assert.equal(response.status,201);assert.equal(response.body.user._id,user);
   assert.equal((await get('/api/users/check',{user})).body.user._id,user);
  }
  assert.equal((await post('/api/users/profile',{user:'alice',body:{name:'Again'}})).status,409);
  assert.equal((await create('unregistered','no-profile')).status,400);
 });
 await t.test('create failure paths, typed idempotency, category reuse and paise',async()=>{
  assert.equal((await post('/api/transactions',{user:'alice',body:transaction()})).status,400);
  for(const [key,data] of [['fraction',{amount:12.34}],['string',{amount:'1234'}],['zero',{amount:0}],['enum',{type:'other'}],['future',{date:'2999-01-01'}],['category',{category:' '}],['description',{description:'x'.repeat(501)}]])assert.equal((await create('alice',key,data)).status,400,key);
  assert.equal((await create('alice','insufficient',{type:'expense',amount:1})).status,400);
  const result=await create('alice','income');assert.equal(result.status,201);assert.equal(result.body.transactionData.amount,10000);assert.equal(result.body.transactionData.balance,'Online');
  const firstId=result.body.transactionID;
  const replay=await create('alice','income',{category:' SALARY '});assert.equal(replay.status,200);assert.equal(replay.headers.get('idempotency-replay'),'true');assert.equal(replay.body.transactionID,firstId);
  assert.equal((await create('alice','income',{amount:999})).status,409);
  const keys=await database.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.userId,'alice'),eq(idempotencyKeys.key,'income')));assert.deepEqual(keys.map(k=>k.type).sort(),['category','transaction']);assert.ok(keys.every(k=>/^[a-f0-9]{64}$/.test(k.hash)));
  const another=await create('alice','second-income',{amount:1234,category:'salary'});assert.equal(another.status,201);
  assert.deepEqual((await database.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.userId,'alice'),eq(idempotencyKeys.key,'second-income')))).map(k=>k.type),['transaction']);
  assert.equal((await create('bob','income',{amount:10000})).status,201);
  assert.equal((await database.select().from(categories).where(eq(categories.userId,'alice'))).length,1);
 });
 await t.test('list, filter, analytics, edit/delete, cross-owner protection and no balance drift',async()=>{
  const expense=await create('alice','expense',{type:'expense',amount:1234,category:'Food'});assert.equal(expense.status,201);
  const id=expense.body.transactionID;
  const list=await get('/api/transactions',{user:'alice'});assert.equal(list.body.transactions.length,3);assert.ok(list.body.transactions.every(row=>row.userId==='alice'));
  const other=await get('/api/transactions',{user:'bob'});assert.equal(other.body.transactions.length,1);assert.equal(other.body.transactions[0].userId,'bob');
  assert.equal((await get('/api/transactions?type=expense&category=FOOD',{user:'alice'})).body.transactions[0]._id,id);
  assert.equal((await get('/api/transactions?type=wrong',{user:'alice'})).status,400);
  assert.equal((await patch('/api/transactions/'+id,{user:'bob',body:{amount:1}})).status,403);
  assert.equal((await del('/api/transactions/'+id,{user:'bob'})).status,403);
  assert.equal((await patch('/api/transactions/not-an-id',{user:'alice',body:{amount:1}})).status,400);
  for(const invalidId of ['f'.repeat(24),v4(),v7().replace(/^(........-....-....-)./,'$1c')]){
   assert.equal((await patch('/api/transactions/'+invalidId,{user:'alice',body:{amount:100}})).status,400);
   assert.equal((await del('/api/transactions/'+invalidId,{user:'alice'})).status,400);
  }
  const missing=v7();assert.equal((await del('/api/transactions/'+missing,{user:'alice'})).status,404);assert.equal((await patch('/api/transactions/'+missing,{user:'alice',body:{amount:100}})).status,404);
  assert.equal((await patch('/api/transactions/'+id,{user:'alice',body:{}})).status,400);
  assert.equal((await patch('/api/transactions/'+id,{user:'alice',body:{amount:-1}})).status,400);
  const edit=await patch('/api/transactions/'+id,{user:'alice',body:{amount:234,category:'FOOD',description:'Edited'}});assert.equal(edit.status,200);assert.equal(edit.body.transactionData.amount,234);
  const analytics=await get('/api/analytics',{user:'alice'});assert.deepEqual(analytics.body.totals,{totalIncome:11234,totalExpense:234,count:3});
  assert.equal((await get('/api/analytics',{user:'bob'})).body.totals.totalIncome,10000);
  assert.equal((await del('/api/transactions/'+id,{user:'alice'})).status,200);
  assert.equal((await del('/api/transactions/'+id,{user:'alice'})).status,400);
  assert.equal((await patch('/api/transactions/'+id,{user:'alice',body:{amount:100}})).status,400);
  const [deleted]=await database.select().from(transactions).where(eq(transactions.id,id));assert.equal(deleted.amount,234n);assert.ok(deleted.deletedAt);
  assert.equal((await get('/api/transactions',{user:'alice'})).body.transactions.length,2);
  const net=(await database.select().from(balances).where(eq(balances.userId,'alice')))[0].balance;assert.equal(net,11234n);
  const lab=await create('alice','lab',{type:'expense',amount:234,category:'Idempotency Lab'});assert.equal(lab.status,201);
  const reset=await del('/api/transactions/lab',{user:'alice'});assert.equal(reset.status,200);assert.equal(reset.body.deletedCount,1);assert.equal(reset.body.balance,11234);
  assert.equal((await del('/api/transactions/lab',{user:'alice'})).body.deletedCount,0);
  assert.equal((await get('/api/transactions',{user:'bob'})).body.transactions.length,1);
 });
 await t.test('busy user lock and safe database failure response',async()=>{
  balanceCache.alice={status:'processing',processingIdempotencyKey:'in-flight',lastUpdatedAt:Date.now()};
  try{assert.equal((await create('alice','different-key')).status,409);}finally{delete balanceCache.alice;}
  await database.execute(sql`alter table transactions rename to transactions_test_failure`);
  try{const failure=await get('/api/transactions',{user:'alice'});assert.equal(failure.status,500);assert.equal(failure.body.message,'Failed to fetch transactions');}
  finally{await database.execute(sql`alter table transactions_test_failure rename to transactions`);}
 });
 await t.test('100 successful requests per isolated user; next returns 429',async()=>{
  for(let i=0;i<100;i++)assert.equal((await get('/api/users/check',{user:'limited'})).status,200,'request '+(i+1));
  const result=await get('/api/users/check',{user:'limited'});assert.equal(result.status,429);assert.match(result.body.message,/Too many requests/);
  assert.equal((await get('/api/users/check',{user:'bob'})).status,200);
 });
 }finally{
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await pg.close();mock.restoreAll();
 }
});
