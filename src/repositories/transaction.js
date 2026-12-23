import { randomBytes, createHash } from 'node:crypto';
import { and, eq, isNull, inArray, desc, sql } from 'drizzle-orm';
import { db } from '../config/postgres.js';
import { users, balances, categories, transactions, idempotencyKeys } from '../schema/postgres.js';
import { dbOperation } from '../utilis/advanceFunctions.js';
export const asPaiseNumber=value=>{const n=Number(value);if(!Number.isSafeInteger(n))throw new RangeError('Amount exceeds safe JSON integer range');return n;};
const sign=(amount,type)=>type==='income'?amount:-amount;
const view=({transaction:t,category,idempotencyKey})=>{const {id,categoryId,idempotencyKeyId,legacyCategory,amount,...rest}=t;return {_id:id,...rest,amount:asPaiseNumber(amount),category,idempotencyKey};};
const selectRows=database=>database.select({transaction:transactions,category:sql`coalesce(${categories.label},${transactions.legacyCategory})`,idempotencyKey:idempotencyKeys.key}).from(transactions).leftJoin(categories,eq(categories.id,transactions.categoryId)).innerJoin(idempotencyKeys,eq(idempotencyKeys.id,transactions.idempotencyKeyId));
const getCategory=async(tx,userId,label)=>{
 await tx.insert(categories).values({userId,key:label,label}).onConflictDoNothing();
 const [c]=await tx.select().from(categories).where(and(eq(categories.userId,userId),eq(categories.key,label)));return c.id;
};
const lockUser=async(tx,userId)=>{const [u]=await tx.select({id:users.id}).from(users).where(eq(users.id,userId)).for('update');return !!u;};
const getBalance=async(tx,userId)=>{
 let [b]=await tx.select().from(balances).where(and(eq(balances.userId,userId),eq(balances.key,'default')));
 if(!b){const [total]=await tx.select({amount:sql`coalesce(sum(case when ${transactions.type}='income' then ${transactions.amount} else -${transactions.amount} end),0)::text`}).from(transactions).where(and(eq(transactions.userId,userId),isNull(transactions.deletedAt),isNull(transactions.balanceId)));const initial=BigInt(total.amount);asPaiseNumber(initial);[b]=await tx.insert(balances).values({userId,key:'default',label:'Default',balance:initial}).returning();}
 return b;
};
const adjustBalance=async(tx,id,delta)=>{
 const [b]=await tx.update(balances).set({balance:sql`${balances.balance} + ${delta.toString()}::bigint`}).where(eq(balances.id,id)).returning({balance:balances.balance});
 asPaiseNumber(b.balance);
};
const hashInput=i=>createHash('sha256').update(JSON.stringify([i.amount,i.type,i.date.toISOString(),i.category,i.description??null])).digest('hex');
export const createTransactionRepository=({database,runDbOperation})=>({
 findById:id=>runDbOperation(async()=>{const [r]=await selectRows(database).where(eq(transactions.id,id));return r?view(r):null;},'Failed to retrieve transaction record'),
 findForUser:({userId,type,category})=>runDbOperation(async()=>(await selectRows(database).where(and(eq(transactions.userId,userId),isNull(transactions.deletedAt),type?eq(transactions.type,type):undefined,category?eq(sql`coalesce(${categories.label},${transactions.legacyCategory})`,category):undefined)).orderBy(desc(transactions.date))).map(view),'Failed to fetch transactions'),
 create:input=>runDbOperation(()=>database.transaction(async tx=>{
  if(!await lockUser(tx,input.userId))return {errorType:400,message:'User profile is required'};
  const hash=hashInput(input);
  const [existing]=await tx.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.userId,input.userId),eq(idempotencyKeys.key,input.idempotencyKey),eq(idempotencyKeys.type,"transaction.create")));
  if(existing){
   if(existing.hash===null)return {errorType:409,message:'Legacy idempotency key has no request hash; reconcile the existing transaction before retrying'};
   if(existing.hash!==hash)return {errorType:409,message:'Idempotency key reused with different input'};
   const [r]=await selectRows(tx).where(eq(transactions.idempotencyKeyId,existing.id));if(!r)throw new Error('Missing idempotent transaction');
   return {transaction:view(r),replay:true};
  }
  const b=await getBalance(tx,input.userId);const amount=BigInt(input.amount);
  if(input.type==='expense'&&b.balance<amount)return {errorType:400,message:'Insufficient balance for this expense transaction'};
  const categoryId=await getCategory(tx,input.userId,input.category);
  const [key]=await tx.insert(idempotencyKeys).values({userId:input.userId,key:input.idempotencyKey,type:"transaction.create",hash}).returning();
  const [row]=await tx.insert(transactions).values({id:randomBytes(12).toString('hex'),userId:input.userId,balanceId:b.id,categoryId,idempotencyKeyId:key.id,amount,type:input.type,date:input.date,description:input.description}).returning();
  await adjustBalance(tx,b.id,sign(amount,input.type));
  const [r]=await selectRows(tx).where(eq(transactions.id,row.id));return {transaction:view(r),replay:false};
 }),'Failed to record the transaction'),
 updateForUser:({transactionId,userId,updateData})=>runDbOperation(()=>database.transaction(async tx=>{
  if(!await lockUser(tx,userId))return null;
  const [old]=await tx.select().from(transactions).where(and(eq(transactions.id,transactionId),eq(transactions.userId,userId),isNull(transactions.deletedAt)));if(!old)return null;
  const changes={updatedAt:new Date()};if(updateData.description!==undefined)changes.description=updateData.description;
  if(updateData.category!==undefined){changes.categoryId=await getCategory(tx,userId,updateData.category);changes.legacyCategory=null;}
  if(updateData.amount!==undefined){changes.amount=BigInt(updateData.amount);await adjustBalance(tx,old.balanceId??(await getBalance(tx,userId)).id,sign(changes.amount-old.amount,old.type));}
  await tx.update(transactions).set(changes).where(eq(transactions.id,transactionId));
  const [r]=await selectRows(tx).where(eq(transactions.id,transactionId));return view(r);
 }),'Failed to update the transaction record'),
 softDeleteForUser:({transactionId,userId,deletedAt})=>runDbOperation(()=>database.transaction(async tx=>{
  if(!await lockUser(tx,userId))return false;
  const b=await getBalance(tx,userId);
  const [old]=await tx.update(transactions).set({deletedAt,updatedAt:deletedAt}).where(and(eq(transactions.id,transactionId),eq(transactions.userId,userId),isNull(transactions.deletedAt))).returning();
  if(!old)return false;await adjustBalance(tx,old.balanceId??b.id,-sign(old.amount,old.type));return true;
 }),'Failed to delete the transaction record'),
 softDeleteLabTransactions:({userId,labCategories,deletedAt})=>runDbOperation(()=>database.transaction(async tx=>{
  if(!await lockUser(tx,userId))return {modifiedCount:0,balance:0};
  const b=await getBalance(tx,userId);
  const cat=await tx.select({id:categories.id}).from(categories).where(and(eq(categories.userId,userId),inArray(categories.label,labCategories)));
  const rows=await tx.update(transactions).set({deletedAt,updatedAt:deletedAt}).where(and(eq(transactions.userId,userId),isNull(transactions.deletedAt),sql`(${transactions.categoryId} in (${sql.join(cat.length?cat.map(c=>sql`${c.id}::uuid`):[sql`null::uuid`],sql`,`)}) or ${inArray(transactions.legacyCategory,labCategories)})`)).returning();
  const deltas=new Map();for(const r of rows)deltas.set(r.balanceId??b.id,(deltas.get(r.balanceId??b.id)??0n)-sign(r.amount,r.type));
  for(const [id,delta] of deltas)await adjustBalance(tx,id,delta);
  const [total]=await tx.select({amount:sql`coalesce(sum(${balances.balance}),0)::text`}).from(balances).where(eq(balances.userId,userId));return {modifiedCount:rows.length,balance:asPaiseNumber(total.amount)};
 }),'Failed to delete lab transactions'),
 getBalanceTotals:userId=>runDbOperation(async()=>(await database.select({_id:transactions.type,totalAmount:sql`sum(${transactions.amount})::text`}).from(transactions).where(and(eq(transactions.userId,userId),isNull(transactions.deletedAt))).groupBy(transactions.type)).map(r=>({...r,totalAmount:asPaiseNumber(r.totalAmount)})),'Failed to fetch balance data'),
 getAnalytics:({userId})=>runDbOperation(async()=>{
 const rows=await database.select({category:sql`coalesce(${categories.label},${transactions.legacyCategory})`,type:transactions.type,amount:sql`sum(${transactions.amount})::text`,count:sql`count(*)::text`}).from(transactions).leftJoin(categories,eq(categories.id,transactions.categoryId)).where(and(eq(transactions.userId,userId),isNull(transactions.deletedAt))).groupBy(sql`coalesce(${categories.label},${transactions.legacyCategory})`,transactions.type);
 let income=0n,expense=0n,count=0n;const categoryMap=new Map();
 for(const r of rows){const n=BigInt(r.amount);if(r.type==='income')income+=n;else expense+=n;count+=BigInt(r.count);categoryMap.set(r.category,(categoryMap.get(r.category)??0n)+sign(n,r.type));}
 return [{totals:[{totalIncome:asPaiseNumber(income),totalExpense:asPaiseNumber(expense),count:asPaiseNumber(count)}],categoryBreakdown:[...categoryMap].map(([_id,n])=>({_id,netBalance:asPaiseNumber(n)}))}];
 },'Failed to fetch analytics data')
});
export const transactionRepository=createTransactionRepository({database:db,runDbOperation:dbOperation});