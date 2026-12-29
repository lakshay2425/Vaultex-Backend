import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { v7 } from "uuid";
import { eq, sql } from "drizzle-orm";
import { users, balances, categories, transactions, idempotencyKeys, labBalances, labTransactions } from "../src/schema/postgres.js";
import { getTransactionPageQuerySchema } from "../src/validationSchemas/transaction.js";
import { resolveTransactionPageQuery, encodeTransactionCursor } from "../src/utilis/transactionPagination.js";

test("strict date validation, local default month, cursor normalization and scope", () => {
  const parse = (q) => getTransactionPageQuerySchema.safeParse({ pagination: "cursor", ...q });
  for (const date of ["2024-02-30","2023-02-29","2024-02-00","2024-13-01","2024-04-31","0000-01-01","2024-2-01","2024-02-29T00:00:00Z"]) {
    assert.equal(parse({ startDate: date, endDate: date }).success, false, date);
  }
  assert.equal(parse({ startDate:"2024-02-29",endDate:"2024-02-29" }).success,true);
  assert.equal(parse({ startDate:"2024-03-01",endDate:"2024-02-29" }).success,false);
  assert.equal(parse({ startDate:"2024-02-29" }).success,false);
  for (const value of ["Mars/Olympus","'UTC'","-05:00",["UTC","UTC"]]) {
    assert.equal(parse({ timeZone:value }).success,false);
  }
  assert.equal(parse({ type:"both" }).success,false);
  assert.equal(parse({ limit:"21" }).success,false);
  const id=v7();
  assert.equal(parse({ balanceId:id.toUpperCase() }).data.balanceId,id);
  assert.deepEqual(parse({ categoryIds:[id,id.toUpperCase()] }).data.categoryIds,[id]);
  const when=new Date("2024-01-31T20:00:00Z");
  const filters=resolveTransactionPageQuery({ userId:"u1", ...parse({timeZone:"Asia/Kolkata"}).data }, when);
  assert.equal(filters.startDate,"2024-02-01");
  assert.equal(filters.endDate,"2024-02-29");
  const cursor=encodeTransactionCursor("2024-02-01T00:00:00.123456Z",id,filters);
  assert.deepEqual(resolveTransactionPageQuery({...filters,cursor}).boundary,{date:"2024-02-01T00:00:00.123456Z",id});
  assert.equal(resolveTransactionPageQuery({...filters,userId:"u2",cursor}),null);
  assert.equal(resolveTransactionPageQuery({...filters,search:"other",cursor}),null);
  assert.equal(resolveTransactionPageQuery({...filters,cursor:cursor+"="}),null);
});

test("transaction-list actual HTTP app: stable cursor, filters, valid calendar days, auth, legacy and no lab/deleted rows", async () => {
  const postgresUrl = process.env.VAULTEX_TEST_POSTGRES_URL;
  let admin, pool, engine, server, dbName;
  try {
    // CI runs this same HTTP contract against a newly created native PostgreSQL database.
    // Local default is disposable PGlite (no production or external service).
    let database;
    if (postgresUrl) {
      admin = new pg.Pool({connectionString:postgresUrl});
      dbName = "vaultex_test_" + v7().replaceAll("-","");
      await admin.query(`CREATE DATABASE "${dbName}"`);
      const url=new URL(postgresUrl);
      url.pathname="/"+dbName;
      pool = new pg.Pool({ connectionString:url.href, options:"-c statement_timeout=10000" });
      database=drizzlePg(pool);
      await migratePg(database,{migrationsFolder:"./drizzle"});
    } else {
      engine = new PGlite();
      database=drizzle(engine);
      await migrate(database,{migrationsFolder:"./drizzle"});
    }
    const own="pagination-owner", other="pagination-other";
    await database.insert(users).values([{id:own,name:"Owner"},{id:other,name:"Other"}]);
    const [online,cash,foreign]=await database.insert(balances).values([
      {userId:own,key:"online",label:"Online"},
      {userId:own,key:"cash",label:"Cash"},
      {userId:other,key:"online",label:"Private owner balance"},
    ]).returning();
    const [food,travel,hidden]=await database.insert(categories).values([
      {userId:own,key:"food",label:"Food & meals"},
      {userId:own,key:"travel",label:"Travel"},
      {userId:other,key:"private",label:"Private category"},
    ]).returning();
    const seed = async ({userId=own,balanceId=online.id,categoryId=food.id,
      type="income",description=null,date,deletedAt=null}) => {
      const [key]=await database.insert(idempotencyKeys).values({
        userId,type:"transaction",key:v7(),hash:"a".repeat(64),
      }).returning();
      const [row]=await database.insert(transactions).values({
        userId,balanceId,categoryId,type,description,date:new Date(date),amount:100n,
        idempotencyKeyId:key.id,deletedAt,
      }).returning();
      // Preserve sub-millisecond database precision across the page boundary.
      await database.update(transactions).set({date:sql`${date}::timestamptz`}).where(eq(transactions.id,row.id));
      return {...row, exactDate:date};
    };
    const febRows=[];
    febRows.push(await seed({date:"2024-01-31T18:30:00.000000Z",description:"Month start IST"}));
    for(let i=0;i<31;i++){
      febRows.push(await seed({
        date: i<7 ? "2024-02-20T00:00:00.123456Z" : "2024-02-20T00:00:00.123457Z",
        balanceId:i%2 ? cash.id : online.id,
        categoryId:i%3 ? food.id : travel.id,
        type:i%2 ? "expense":"income",
        description:i===1 ? "Cafe 100%_! literal" : i===2 ? "CAFE 100xy literal":"A note",
      }));
    }
    febRows.push(await seed({date:"2024-02-29T18:29:59.999999Z",description:"Last microsecond IST"}));
    await seed({date:"2024-01-31T18:29:59.999999Z",description:"Before February IST"});
    await seed({date:"2024-02-29T18:30:00.000000Z",description:"After February IST"});
    await seed({date:"2024-02-20T00:00:00.000000Z",deletedAt:new Date("2024-02-21"),description:"soft deleted"});
    await seed({userId:other,balanceId:foreign.id,categoryId:hidden.id,date:"2024-02-27T00:00:00.000000Z",description:"foreign"});
    const now=await seed({date:new Date().toISOString().replace(/(\\.\\d{3})Z$/,"$1000Z"),description:"Current month"});
    // US DST boundary: March 2024 in New York starts at 05Z and ends April 1 at 04Z.
    const beforeDst=await seed({date:"2024-03-01T04:59:59.999999Z"});
    const startDst=await seed({date:"2024-03-01T05:00:00.000000Z"});
    const endDst=await seed({date:"2024-04-01T03:59:59.999999Z"});
    const afterDst=await seed({date:"2024-04-01T04:00:00.000000Z"});
    await database.insert(labBalances).values({userId:own});
    await database.insert(labTransactions).values({userId:own,category:"Concurrency Lab",type:"income",amount:100n,date:new Date("2024-02-20"),idempotencyKey:"lab",payloadHash:"b".repeat(64)});

    Object.assign(process.env,{
      NODE_ENV:"development",BYPASS_AUTH:"false",AUTH_URL:"http://127.0.0.1:3001",
      FRONTEND_URL:"http://127.0.0.1:5173",DATABASE_URL:"postgresql://unused:unused@127.0.0.1:1/vaultex_test",
    });
    mock.module(new URL("../src/config/postgres.js",import.meta.url).href,{
      namedExports:{db:database,connectToDatabase:async()=>{},checkDatabaseConnection:async()=>{},closeDatabase:async()=>{}},
    });
    mock.module(new URL("../src/utilis/jwt.js",import.meta.url).href,{
      namedExports:{verifyToken:async(token)=>({sub:[own,other].includes(token)?token:undefined})},
    });
    const {default:app}=await import("../app.js");
    server=app.listen(0,"127.0.0.1");
    await new Promise(resolve=>server.once("listening",resolve));
    const origin="http://127.0.0.1:"+server.address().port;
    const request=async(params="",user=own)=>{
      const res=await fetch(origin+"/api/transactions"+(params?"?"+params:""),{
        headers:{"X-Vaultex-Money-Unit":"paise",...(user?{cookie:"token="+user}:{})},
      });
      return {status:res.status,body:await res.json(),headers:res.headers};
    };
    const base="pagination=cursor&startDate=2024-02-01&endDate=2024-02-29&timeZone=Asia%2FKolkata";
    assert.equal((await request(base,null)).status,400);
    assert.equal((await request(base,"invalid")).status,401);
    const first=await request(base);
    assert.equal(first.status,200,JSON.stringify(first.body));
    assert.equal(first.headers.get("cache-control"),"no-store");
    assert.equal(first.body.transactions.length,20);
    assert.equal(first.body.hasMore,true);
    assert.ok(first.body.nextCursor);
    const expected=febRows.sort((a,b)=>b.exactDate.localeCompare(a.exactDate)||b.id.localeCompare(a.id));
    assert.deepEqual(first.body.transactions.map(r=>r._id),expected.slice(0,20).map(r=>r.id));
    const second=await request(base+"&cursor="+first.body.nextCursor);
    assert.equal(second.status,200,JSON.stringify(second.body));
    assert.deepEqual(second.body.transactions.map(r=>r._id),expected.slice(20).map(r=>r.id));
    assert.equal(second.body.hasMore,false);
    assert.equal(second.body.nextCursor,null);
    // Cursor remains valid after the boundary row is soft-deleted.
    const boundaryId=first.body.transactions.at(-1)._id;
    await database.update(transactions).set({deletedAt:new Date()}).where(eq(transactions.id,boundaryId));
    assert.deepEqual((await request(base+"&cursor="+first.body.nextCursor)).body.transactions.map(r=>r._id),expected.slice(20).map(r=>r.id));
    assert.equal((await request(base+"&cursor="+first.body.nextCursor+"&type=income")).status,400);
    assert.equal((await request(base+"&cursor="+first.body.nextCursor,other)).status,400);
    assert.equal((await request(base+"&cursor=bad")).status,400);
    assert.equal((await request(base+"&balanceId="+foreign.id)).status,404);
    assert.equal((await request(base+"&categoryIds="+hidden.id)).status,404);
    assert.equal((await request(base+"&categoryIds="+food.id+"&categoryIds="+hidden.id)).status,404);
    assert.equal((await request(base+"&balanceId="+v7())).status,404);
    assert.equal((await request(base+"&categoryIds="+v7())).status,404);
    const literal=await request(base+"&search="+encodeURIComponent("cAfE 100%_!"));
    assert.equal(literal.status,200);
    // Fixture may not be the deleted boundary row.
    const expectedLiteral=expected.filter(r=>r.id!==boundaryId && r.description==="Cafe 100%_! literal").map(r=>r.id);
    assert.deepEqual(literal.body.transactions.map(r=>r._id),expectedLiteral);
    const combined=await request(base+"&balanceId="+cash.id+"&type=expense&categoryIds="+food.id+"&categoryIds="+travel.id+"&search=food");
    assert.equal(combined.status,200);
    const combinedExpected=expected.filter(r=>r.id!==boundaryId&&r.balanceId===cash.id&&r.type==="expense"&&r.categoryId===food.id);
    assert.deepEqual(combined.body.transactions.map(r=>r._id),combinedExpected.map(r=>r.id));
    const empty=await request(base+"&search=doesnotexist");
    assert.deepEqual({transactions:empty.body.transactions,hasMore:empty.body.hasMore,nextCursor:empty.body.nextCursor},
      { transactions:[],hasMore:false,nextCursor:null });
    for(const bad of [
      "pagination=cursor&startDate=2024-02-30&endDate=2024-02-29",
      "pagination=cursor&startDate=2024-03-01&endDate=2024-02-29",
      "pagination=cursor&startDate=2024-02-01",
      "pagination=cursor&timeZone=Invalid%2FZone",
      "pagination=cursor&limit=19",
      "pagination=cursor&type=both",
      "pagination=cursor&categoryIds=bad",
      "pagination=cursor&balanceId=bad",
      "cursor=bad",
    ]) assert.equal((await request(bad)).status,400,bad);
    const current=await request("pagination=cursor");assert.equal(current.status,200);
    assert.ok(current.body.transactions.some(r=>r._id===now.id));
    const march=await request("pagination=cursor&startDate=2024-03-01&endDate=2024-03-31&timeZone=America%2FNew_York");
    assert.equal(march.status,200,JSON.stringify(march.body));
    assert.deepEqual(march.body.transactions.map(r=>r._id),[endDst.id,startDst.id]);
    assert.ok(!march.body.transactions.some(r=>[beforeDst.id,afterDst.id].includes(r._id)));
    const legacy=await request();assert.equal(legacy.status,200);
    assert.ok(legacy.body.transactions.length>20);assert.equal(legacy.body.hasMore,undefined);
    const legacyCategory=await request("category=Travel&type=income");
    assert.equal(legacyCategory.status,200);
    assert.ok(legacyCategory.body.transactions.length>0);
    assert.ok(legacyCategory.body.transactions.every(r=>r.category==="Travel"&&r.type==="income"));
    assert.equal(legacy.body.transactions.some(r=>r.userId!==own||r.deletedAt!==null),false);
    const indexes=await database.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename='transactions' AND indexname IN ('txn_user_active_date_id','txn_user_balance_active_date_id')`);
    assert.equal(indexes.rows.length,2);
  } finally {
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    mock.restoreAll();
    if(engine)await engine.close();
    if(pool)await pool.end();
    if(admin){if(dbName)await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);await admin.end();}
  }
});
