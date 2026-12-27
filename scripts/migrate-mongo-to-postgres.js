import { MongoClient } from 'mongodb';
import { fileURLToPath } from 'node:url';
import { and,eq,sql } from 'drizzle-orm';
import { users,balances,labBalances } from '../src/schema/postgres.js';

const sourceId=value=>{if(value==null||!String(value).trim())throw new Error('Missing source user ID');return String(value);};
const date=value=>{if(value==null)throw new Error('Missing source timestamp');const d=new Date(value);if(!Number.isFinite(d.getTime()))throw new Error('Invalid source timestamp');return d;};
const str=(value,name)=>{if(typeof value!=='string'||!value.trim())throw new Error('Invalid '+name);return value;};
function checkUser(actual,expected){
 for(const [key,value] of Object.entries(expected)){
  const got=actual?.[key];
  if(value instanceof Date?!(got instanceof Date)||got.getTime()!==value.getTime():got!==value)
   throw new Error('Existing target differs for '+expected.id+' field '+key);
 }
}

// Intentionally users-only. Never read legacy transactions or touch target ledger data.
export async function migrateUsers({sourceUsers,database}){
 return database.transaction(async tx=>{
  await tx.execute(sql`select pg_advisory_xact_lock(837261901)`);
  const seen=new Set(),perUser=[];
  let usersInserted=0,balancesInserted=0,labBalancesInserted=0;
  for await(const u of sourceUsers){
   const userId=sourceId(u._id);
   if(seen.has(userId))throw new Error('Duplicate source user '+userId);
   seen.add(userId);
   const row={id:userId,name:str(u.name,'user name'),role:str(u.role??'user','role'),plan:str(u.plan??'free','plan'),createdAt:date(u.createdAt),updatedAt:date(u.updatedAt)};
   const [newUser]=await tx.insert(users).values(row).onConflictDoNothing().returning();
   if(newUser)usersInserted++;
   else {
    const [existing]=await tx.select().from(users).where(eq(users.id,userId));
    checkUser(existing,row);
   }
   const [newBalance]=await tx.insert(balances).values({userId,key:'online',label:'Online',balance:0n}).onConflictDoNothing().returning();
   if(newBalance)balancesInserted++;
   const [existingBalance]=newBalance?[]:await tx.select().from(balances).where(and(eq(balances.userId,userId),eq(balances.key,'online')));
   const balance=newBalance??existingBalance;
   if(!balance||balance.label!=='Online')throw new Error('Online balance label mismatch: '+userId);
   const [newLabBalance]=await tx.insert(labBalances).values({userId}).onConflictDoNothing().returning({userId:labBalances.userId,balance:labBalances.balance});
   if(newLabBalance)labBalancesInserted++;
   const [existingLabBalance]=newLabBalance?[]:await tx.select({userId:labBalances.userId,balance:labBalances.balance}).from(labBalances).where(eq(labBalances.userId,userId));
   const labBalance=newLabBalance??existingLabBalance;
   if(!labBalance)throw new Error('Lab balance missing for user: '+userId);
   // Existing balances may have legitimate activity. Do NOT update/reset them.
   perUser.push({userId,mongodb:{users:1},postgresql:{users:1},onlineBalance:{id:balance.id,key:balance.key,label:balance.label,amountPaise:balance.balance.toString(),created:!!newBalance},labBalance:{amountPaise:labBalance.balance.toString(),created:!!newLabBalance}});
  }
  const [{count:targetUsers}]=await tx.select({count:sql`count(*)::text`}).from(users);
  const [{count:targetOnline}]=await tx.select({count:sql`count(*)::text`}).from(balances).where(eq(balances.key,'online'));
  const [{count:targetLabBalances}]=await tx.select({count:sql`count(*)::text`}).from(labBalances);
  return {mongodb:{users:seen.size},postgresql:{matchedUsers:seen.size,matchedOnlineBalances:perUser.length,matchedLabBalances:perUser.length,totalUsers:Number(targetUsers),totalOnlineBalances:Number(targetOnline),totalLabBalances:Number(targetLabBalances)},inserted:{users:usersInserted,balances:balancesInserted,labBalances:labBalancesInserted},perUser};
 });
}
async function main(){
 const uri=process.env.MONGO_URI,dbName=process.env.MONGO_DB_NAME;
 if(!uri||!dbName||!process.env.DATABASE_URL)throw new Error('Set MONGO_URI, MONGO_DB_NAME and DATABASE_URL explicitly');
 if(process.env.CONFIRM_MIGRATION!=='yes')throw new Error('Stop writes to both databases and set CONFIRM_MIGRATION=yes');
 const client=new MongoClient(uri);
 const {db,closeDatabase}=await import('../src/config/postgres.js');
 try {
  await client.connect();
  const result=await migrateUsers({sourceUsers:client.db(dbName).collection('users').find({}),database:db});
  console.log(JSON.stringify(result,null,2));
 }finally{await client.close();await closeDatabase();}
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch(err=>{console.error('Migration aborted:',err.message);process.exitCode=1;});
