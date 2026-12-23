import { MongoClient } from 'mongodb';
import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import { users,transactions,idempotencyKeys } from '../src/schema/postgres.js';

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
const add=(map,id,amount=0n)=>{const row=map.get(id)??{count:0,totalPaise:0n};row.count++;row.totalPaise+=amount;map.set(id,row);};
export async function migrateLegacy({sourceUsers,sourceTransactions,database}){
 return database.transaction(async tx=>{
 // Prevent concurrent import runs. Stop application writes before invoking.
 await tx.execute(sql`select pg_advisory_xact_lock(837261901)`);
 let userCount=0,txnCount=0,usersInserted=0,transactionsInserted=0;
 const sourceCounts=new Map(),sourceIds=new Set(),transactionIds=new Set();
 for await(const u of sourceUsers){
 const userId=id(u._id);if(sourceIds.has(userId))throw new Error('Duplicate source user '+userId);sourceIds.add(userId);
 const row={id:userId,name:str(u.name,'user name'),role:str(u.role??'user','role'),plan:str(u.plan??'free','plan'),createdAt:date(u.createdAt),updatedAt:date(u.updatedAt)};
 const [inserted]=await tx.insert(users).values(row).onConflictDoNothing().returning();
 if(inserted)usersInserted++;else{const [existing]=await tx.select().from(users).where(eq(users.id,row.id));checkRow(existing,row);}
 userCount++;sourceCounts.set(row.id,{count:0,totalPaise:0n});
 }
 for await(const t of sourceTransactions){
 const transactionId=id(t._id),userId=id(t.userId);if(!/^[0-9a-f]{24}$/i.test(transactionId))throw new Error('Invalid legacy transaction ID '+transactionId);
 if(transactionIds.has(transactionId))throw new Error('Duplicate source transaction ID '+transactionId);transactionIds.add(transactionId);
 if(!sourceIds.has(userId))throw new Error('Orphan transaction '+transactionId);
 const key=str(t.idempotencyKey,'idempotency key',255);
 if(!['income','expense'].includes(t.type))throw new Error('Invalid transaction type '+transactionId);
 const type='transaction.create';let [idem]=await tx.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.userId,userId),eq(idempotencyKeys.type,type),eq(idempotencyKeys.key,key)));
 if(!idem){[idem]=await tx.insert(idempotencyKeys).values({userId,key,type,hash:null}).returning();}
 if(idem.hash!==null)throw new Error('Existing idempotency key has nonlegacy hash: '+transactionId);
 const row={id:transactionId,userId,balanceId:null,categoryId:null,legacyCategory:str(t.category,'category',50),idempotencyKeyId:idem.id,amount:rupeesToPaise(t.amount),type:t.type,date:date(t.date),description:t.description==null?null:str(t.description,'description',500),deletedAt:t.deletedAt==null?null:date(t.deletedAt),createdAt:date(t.createdAt),updatedAt:date(t.updatedAt)};
 const [inserted]=await tx.insert(transactions).values(row).onConflictDoNothing().returning();
 if(inserted)transactionsInserted++;else {const [existing]=await tx.select().from(transactions).where(eq(transactions.id,row.id));checkRow(existing,row);}
 txnCount++;add(sourceCounts,userId,row.deletedAt?0n:row.type==='income'?row.amount:-row.amount);
 }
 const targetUsers=await tx.select({id:users.id}).from(users);
 const groups=await tx.select({userId:transactions.userId,count:sql`count(*)::text`,total:sql`coalesce(sum(case when ${transactions.deletedAt} is not null then 0 when ${transactions.type}='income' then ${transactions.amount} else -${transactions.amount} end),0)::text`}).from(transactions).groupBy(transactions.userId);
 const targetCounts=new Map(groups.map(r=>[r.userId,{count:Number(r.count),totalPaise:BigInt(r.total)}]));
 if(targetUsers.length!==userCount||targetUsers.some(u=>!sourceIds.has(u.id)))throw new Error('Source and target user counts/IDs differ');
 const targetTxnCount=groups.reduce((sum,r)=>sum+Number(r.count),0);if(txnCount!==targetTxnCount)throw new Error('Source and target transaction counts differ');
 const perUser=[...sourceCounts].map(([userId,mongo])=>{const pg=targetCounts.get(userId)??{count:0,totalPaise:0n};if(pg.count!==mongo.count||pg.totalPaise!==mongo.totalPaise)throw new Error('Per-user reconciliation failed for '+userId);return {userId,mongoTransactions:mongo.count,postgresTransactions:pg.count,mongoNetPaise:mongo.totalPaise.toString(),postgresNetPaise:pg.totalPaise.toString()};});
 return {mongodb:{users:userCount,transactions:txnCount,total:userCount+txnCount},postgresql:{users:targetUsers.length,transactions:targetTxnCount,total:targetUsers.length+targetTxnCount},inserted:{users:usersInserted,transactions:transactionsInserted},perUser};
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
