import { MongoClient } from 'mongodb';
import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import { normalizeCategory } from '../src/utilis/category.js';
import { users,transactions,idempotencyKeys,balances,categories,LEGACY_TRANSACTION_HASH_UNAVAILABLE } from '../src/schema/postgres.js';

export function rupeesToPaise(value){
 const str=String(value);const match=/^(\d+)(?:\.(\d{1,2}))?$/.exec(str);
 if(!match)throw new Error('Invalid or sub-paise legacy amount: '+str);
 const amount=BigInt(match[1])*100n+BigInt((match[2]??'').padEnd(2,'0')||'0');
 if(amount<=0n||amount>100000000000n)throw new Error('Legacy amount out of permitted range: '+str);
 return amount;
}
const id=value=>{if(value==null||String(value).trim()==='')throw new Error('Missing source ID');return String(value);};
const date=value=>{if(value==null)throw new Error('Missing source timestamp');const d=new Date(value);if(!Number.isFinite(d.getTime()))throw new Error('Invalid source timestamp');return d;};
const str=(v,n,max)=>{if(typeof v!=='string'||!v.trim()||(max&&v.length>max))throw new Error('Invalid '+n);return v;};
function checkRow(actual,expected){
 for(const [key,value] of Object.entries(expected)){
 const got=actual?.[key];if(value instanceof Date?!(got instanceof Date)||got.getTime()!==value.getTime():got!==value)throw new Error('Existing target differs for '+expected.id+' field '+key);
 }
}
const emptyCounts=()=>({count:0,totalPaise:0n,incomePaise:0n,expensePaise:0n,deleted:0});
const add=(map,id,transaction)=>{const row=map.get(id)??emptyCounts();row.count++;if(transaction.deletedAt)row.deleted++;else if(transaction.type==='income'){row.incomePaise+=transaction.amount;row.totalPaise+=transaction.amount;}else{row.expensePaise+=transaction.amount;row.totalPaise-=transaction.amount;}map.set(id,row);};
export async function migrateLegacy({sourceUsers,sourceTransactions,database}){
 return database.transaction(async tx=>{
 // Prevent concurrent import runs. Stop application writes before invoking.
 await tx.execute(sql`select pg_advisory_xact_lock(837261901)`);
 let userCount=0,txnCount=0,usersInserted=0,transactionsInserted=0;
 const sourceCounts=new Map(),sourceIds=new Set(),transactionIds=new Set(),onlineBalances=new Map(),sourceCategories=new Map();
 for await(const u of sourceUsers){
 const userId=id(u._id);if(sourceIds.has(userId))throw new Error('Duplicate source user '+userId);sourceIds.add(userId);
 const row={id:userId,name:str(u.name,'user name'),role:str(u.role??'user','role'),plan:str(u.plan??'free','plan'),createdAt:date(u.createdAt),updatedAt:date(u.updatedAt)};
 const [inserted]=await tx.insert(users).values(row).onConflictDoNothing().returning();
 if(inserted)usersInserted++;else{const [existing]=await tx.select().from(users).where(eq(users.id,row.id));checkRow(existing,row);}
 userCount++;sourceCounts.set(row.id,emptyCounts());
 const [createdBalance]=await tx.insert(balances).values({userId,key:'online',label:'Online',balance:0n}).onConflictDoNothing().returning();
 const [existingBalance]=createdBalance?[]:await tx.select().from(balances).where(and(eq(balances.userId,userId),eq(balances.key,'online')));
 const balance=createdBalance??existingBalance;if(!balance||balance.label!=='Online')throw new Error('Online balance mismatch: '+userId);onlineBalances.set(userId,{row:balance,created:!!createdBalance});
 }
 for await(const t of sourceTransactions){
 const transactionId=id(t._id),userId=id(t.userId);if(!/^[0-9a-f]{24}$/i.test(transactionId))throw new Error('Invalid legacy transaction ID '+transactionId);
 if(transactionIds.has(transactionId))throw new Error('Duplicate source transaction ID '+transactionId);transactionIds.add(transactionId);
 if(!sourceIds.has(userId))throw new Error('Orphan transaction '+transactionId);
 const key=str(t.idempotencyKey,'idempotency key',255);
 if(!['income','expense'].includes(t.type))throw new Error('Invalid transaction type '+transactionId);
 const type='transaction';let [idem]=await tx.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.userId,userId),eq(idempotencyKeys.type,type),eq(idempotencyKeys.key,key)));
 if(!idem){[idem]=await tx.insert(idempotencyKeys).values({userId,key,type,hash:LEGACY_TRANSACTION_HASH_UNAVAILABLE}).returning();}
 if(idem.hash!==LEGACY_TRANSACTION_HASH_UNAVAILABLE)throw new Error('Existing idempotency key has nonlegacy hash: '+transactionId);
 const {key:categoryKey,label}=normalizeCategory(t.category);const [newCategory]=await tx.insert(categories).values({userId,key:categoryKey,label}).onConflictDoNothing().returning();
 const [existingCategory]=newCategory?[]:await tx.select().from(categories).where(and(eq(categories.userId,userId),eq(categories.key,categoryKey)));
 const category=newCategory??existingCategory;if(!category||category.label!==label||category.idempotencyKeyId!==null)throw new Error('Category label mismatch: '+userId+'/'+categoryKey);
 sourceCategories.set(JSON.stringify([userId,categoryKey]),category);
 const row={id:transactionId,userId,balanceId:onlineBalances.get(userId).row.id,categoryId:category.id,idempotencyKeyId:idem.id,amount:rupeesToPaise(t.amount),type:t.type,date:date(t.date),description:t.description==null?null:str(t.description,'description',500),deletedAt:t.deletedAt==null?null:date(t.deletedAt),createdAt:date(t.createdAt),updatedAt:date(t.updatedAt)};
 const [inserted]=await tx.insert(transactions).values(row).onConflictDoNothing().returning();
 if(inserted)transactionsInserted++;else {const [existing]=await tx.select().from(transactions).where(eq(transactions.id,row.id));checkRow(existing,row);}
 txnCount++;add(sourceCounts,userId,row);
 }
 const targetUsers=await tx.select({id:users.id}).from(users);
 const targetTxns=await tx.select().from(transactions);
 const targetCategories=await tx.select().from(categories);
 const targetBalances=await tx.select().from(balances);
 const targetIdem=await tx.select().from(idempotencyKeys);
 const targetCounts=new Map();
 for(const r of targetTxns){if(!transactionIds.has(r.id))throw new Error('Unexpected target transaction '+r.id);add(targetCounts,r.userId,r);}
 if(targetUsers.length!==userCount||targetUsers.some(u=>!sourceIds.has(u.id)))throw new Error('Source and target user counts/IDs differ');
 if(txnCount!==targetTxns.length||targetIdem.length!==txnCount)throw new Error('Source and target transaction/idempotency counts differ');
 if(targetCategories.length!==sourceCategories.size||targetCategories.some(c=>{const expected=sourceCategories.get(JSON.stringify([c.userId,c.key]));return !expected||expected.id!==c.id||expected.label!==c.label||c.idempotencyKeyId!==null;}))throw new Error('Category reconciliation failed');
 if(targetBalances.length!==userCount||targetBalances.some(b=>!onlineBalances.has(b.userId)||b.key!=='online'||b.label!=='Online'))throw new Error('Online balance reconciliation failed');
 const perUser=[];
 for(const [userId,mongo] of sourceCounts){
 const pg=targetCounts.get(userId)??emptyCounts();
 for(const key of Object.keys(mongo))if(pg[key]!==mongo[key])throw new Error('Per-user reconciliation failed for '+userId+' field '+key);
 const {row:balance,created}=onlineBalances.get(userId);
 if(!Number.isSafeInteger(Number(mongo.totalPaise)))throw new Error('Balance exceeds safe JSON range for '+userId);
 if(created)await tx.update(balances).set({balance:mongo.totalPaise}).where(eq(balances.id,balance.id));
 else if(balance.balance!==mongo.totalPaise)throw new Error('Existing online balance differs for '+userId);
 const [actual]=await tx.select().from(balances).where(eq(balances.id,balance.id));if(actual.balance!==mongo.totalPaise)throw new Error('Balance verification failed');
 const format=x=>({transactions:x.count,deleted:x.deleted,incomePaise:x.incomePaise.toString(),expensePaise:x.expensePaise.toString(),netPaise:x.totalPaise.toString()});
 perUser.push({userId,mongodb:format(mongo),postgresql:format(pg),mongoTransactions:mongo.count,postgresTransactions:pg.count,mongoNetPaise:mongo.totalPaise.toString(),postgresNetPaise:pg.totalPaise.toString(),onlineBalance:{id:balance.id,key:balance.key,label:balance.label,amountPaise:actual.balance.toString()},categories:[...sourceCategories.values()].filter(c=>c.userId===userId).map(({id,key,label})=>({id,key,label}))});
 }
 return {mongodb:{users:userCount,transactions:txnCount,total:userCount+txnCount},postgresql:{users:targetUsers.length,transactions:targetTxns.length,total:targetUsers.length+targetTxns.length},generated:{balances:targetBalances.length,categories:targetCategories.length,idempotencyKeys:targetIdem.length},inserted:{users:usersInserted,transactions:transactionsInserted},perUser};
 });
}
async function main(){
 const uri=process.env.MONGO_URI,dbName=process.env.MONGO_DB_NAME;
 if(!uri||!dbName||!process.env.DATABASE_URL)throw new Error('Set MONGO_URI, MONGO_DB_NAME and DATABASE_URL explicitly');
 if(process.env.CONFIRM_MIGRATION!=='yes')throw new Error('Stop writes to both databases and set CONFIRM_MIGRATION=yes');
 const client=new MongoClient(uri);
 const {db,closeDatabase}=await import('../src/config/postgres.js');
 try{await client.connect();const m=client.db(dbName);const result=await migrateLegacy({sourceUsers:m.collection('users').find({}),sourceTransactions:m.collection('transactions').find({}),database:db});console.log(JSON.stringify(result,null,2));}finally{await client.close();await closeDatabase();}
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch(err=>{console.error('Migration aborted:',err.message);process.exitCode=1;});
