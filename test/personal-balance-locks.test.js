import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { v7 } from "uuid";
import { and, eq } from "drizzle-orm";
import { createTransactionHandler } from "../src/controllers/transactions.js";
import { checkBalanceOwnership } from "../src/middleware/ownershipMiddleware.js";
import { createTransactionRepository } from "../src/repositories/transaction.js";
import { createBalanceRepository } from "../src/repositories/balance.js";
import { createUserRepository } from "../src/repositories/user.js";
import {
  balances,
  categories,
  idempotencyKeys,
  transactions,
} from "../src/schema/postgres.js";
import { dbOperation } from "../src/utilis/advanceFunctions.js";
import { requirePaiseContract } from "../src/middleware/moneyUnit.js";

const fixture = async (database) => {
  const userRepo = createUserRepository({
    database,
    runDbOperation: dbOperation,
  });
  const balanceRepo = createBalanceRepository({
    database,
    runDbOperation: dbOperation,
  });
  const repo = createTransactionRepository({
    database,
    runDbOperation: dbOperation,
  });
  await userRepo.create({ _id: "owner", name: "Owner" });
  await userRepo.create({ _id: "other", name: "Other" });
  const { balance: online } = await balanceRepo.createForUser({ userId: "owner", label: "Online" });
  const { balance: other } = await balanceRepo.createForUser({ userId: "other", label: "Online" });
  const { balance: cash } = await balanceRepo.createForUser({
    userId: "owner",
    label: "Cash",
  });
  const input = {
    userId: "owner",
    balanceId: online.id,
    amount: 1000,
    type: "income",
    date: new Date("2020-01-01"),
    category: "Salary",
    idempotencyKey: "seed",
  };
  const read = async (id) => {
    const [row] = await database
      .select()
      .from(balances)
      .where(eq(balances.id, id));
    return row.balance;
  };
  return { repo, balanceRepo, online, cash, other, input, read };
};

test("personal transaction API checks balance ownership and returns selected balance; writes are isolated", async () => {
  const engine = new PGlite();
  const database = drizzle(engine);
  let server;
  try {
    await migrate(database, { migrationsFolder: "./drizzle" });
    const { repo, balanceRepo, online, cash, other, input, read } =
      await fixture(database);
    const app = express();
    app.use(express.json());
    app.post(
      "/api/transactions",
      requirePaiseContract,
      (req, _res, next) => {
        // Authentication is stubbed here; ownership and handler are production code.
        req.user = { userId: "owner" };
        next();
      },
      checkBalanceOwnership({ repository: balanceRepo }),
      createTransactionHandler(repo),
    );
    app.use((error, _req, res, _next) =>
      res.status(error.statusCode || 500).json({ message: error.message }),
    );
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const post = (body, key = "seed") =>
      fetch(`http://127.0.0.1:${server.address().port}/api/transactions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Vaultex-Money-Unit": "paise",
          "X-Idempotency-Key": key,
        },
        body: JSON.stringify(body),
      });
    assert.equal((await post({ ...input, balanceId: undefined })).status, 400);
    assert.equal(
      (await post({ ...input, balanceId: "not-a-uuid" })).status,
      400,
    );
    assert.equal((await post({ ...input, balanceId: v7() })).status, 404);
    assert.equal((await post({ ...input, balanceId: other.id })).status, 404);
    const response = await post({
      ...input,
      balanceId: cash.id.toUpperCase(),
      userId: "other",
    });
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.equal(created.transactionData.balance, "Cash");
    assert.equal(created.transactionData.balanceId, cash.id);
    assert.equal(created.transactionData.userId, "owner");
    assert.equal(created.balancePaise, 1000);
    assert.equal(await read(online.id), 0n);
    assert.equal(await read(cash.id), 1000n);
    const replay = await post({ ...input, balanceId: cash.id });
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get("Idempotency-Replay"), "true");
    assert.equal((await replay.json()).transactionID, created.transactionID);
    assert.equal((await post(input)).status, 409);
    assert.equal(
      (await post({ ...input, balanceId: cash.id, description: "different" }))
        .status,
      409,
    );
    assert.equal(
      (
        await repo.create({
          ...input,
          balanceId: other.id,
          idempotencyKey: "foreign",
        })
      ).errorType,
      404,
    );
    // Failed requests must not reserve their idempotency key.
    const expense = {
      ...input,
      balanceId: cash.id,
      type: "expense",
      amount: 2000,
      idempotencyKey: "expense",
    };
    assert.equal((await repo.create(expense)).errorType, 400);
    assert.equal(
      (
        await database
          .select()
          .from(idempotencyKeys)
          .where(eq(idempotencyKeys.key, "expense"))
      ).length,
      0,
    );
    await repo.create({ ...input, balanceId: cash.id, idempotencyKey: "more" });
    const spent = await repo.create(expense);
    assert.equal(spent.balancePaise, 0);
    assert.equal(
      await repo.softDeleteForUser({
        transactionId: spent.transaction._id,
        userId: "other",
        deletedAt: new Date(),
      }),
      false,
    );
    assert.equal(
      await repo.softDeleteForUser({
        transactionId: spent.transaction._id,
        userId: "owner",
        deletedAt: new Date(),
      }),
      true,
    );
    assert.equal(
      await repo.softDeleteForUser({
        transactionId: spent.transaction._id,
        userId: "owner",
        deletedAt: new Date(),
      }),
      false,
    );
    assert.equal(await read(cash.id), 2000n);
    await repo.updateForUser({
      transactionId: created.transactionID,
      userId: "owner",
      updateData: { amount: 1500 },
    });
    assert.equal(await read(cash.id), 2500n);
    assert.equal(await read(online.id), 0n);
    assert.equal(await read(other.id), 0n);
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await engine.close();
  }
});

const postgresUrl = process.env.VAULTEX_TEST_POSTGRES_URL;
test(
  "real PostgreSQL: independent balance locks, shared key/category races, concurrent edit/delete",
  { skip: !postgresUrl, timeout: 30000 },
  async () => {
    // Explicit opt-in with a disposable local PostgreSQL server. Use a new database.
    const dbName = "vaultex_test_" + v7().replaceAll("-", "");
    const admin = new pg.Pool({ connectionString: postgresUrl });
    let pool;
    let lock;
    try {
      await admin.query(`CREATE DATABASE "${dbName}"`);
      const testUrl = new URL(postgresUrl);
      testUrl.pathname = "/" + dbName;
      pool = new pg.Pool({
        connectionString: testUrl.href,
        options: "-c statement_timeout=10000",
        application_name: dbName,
        max: 8,
      });
      const database = drizzlePg(pool);
      await migratePg(database, {
        migrationsFolder: "./drizzle",
      });
      const { repo, online, cash, input, read } = await fixture(database);
      await repo.create(input);
      lock = await pool.connect();
      await lock.query("BEGIN");
      await lock.query(
        "SELECT id FROM balances WHERE id = $1 AND user_id = $2 FOR UPDATE",
        [online.id, "owner"],
      );
      let settled = false;
      const same = repo
        .create({ ...input, idempotencyKey: "same-lock" })
        .then((result) => {
          settled = true;
          return result;
        });
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const { rows } = await admin.query(
          "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'",
          [dbName],
        );
        if (rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(
        waiting,
        true,
        "same-balance request should be blocked on a PostgreSQL lock",
      );
      const different = await repo.create({
        ...input,
        balanceId: cash.id,
        idempotencyKey: "different-lock",
      });
      assert.equal(different.balancePaise, 1000);
      assert.equal(settled, false);
      await lock.query("COMMIT");
      lock.release();
      lock = null;
      assert.equal((await same).balancePaise, 2000);

      const sameKey = await Promise.all([
        repo.create({ ...input, idempotencyKey: "shared-key" }),
        repo.create({
          ...input,
          balanceId: cash.id,
          idempotencyKey: "shared-key",
        }),
      ]);
      assert.equal(
        sameKey.filter((result) => result.errorType === 409).length,
        1,
      );
      assert.equal(
        sameKey.filter((result) => result.transaction && !result.replay).length,
        1,
      );

      const categoryRace = await Promise.all([
        repo.create({
          ...input,
          category: "New category",
          idempotencyKey: "new-cat-a",
        }),
        repo.create({
          ...input,
          balanceId: cash.id,
          category: "New category",
          idempotencyKey: "new-cat-b",
        }),
      ]);
      assert.equal(
        categoryRace[0].transaction.categoryId,
        categoryRace[1].transaction.categoryId,
      );
      const categoryKeys = await database
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.userId, "owner"),
            eq(idempotencyKeys.type, "category"),
          ),
        );
      assert.equal(
        categoryKeys.filter((k) => ["new-cat-a", "new-cat-b"].includes(k.key))
          .length,
        1,
      );
      assert.equal(
        (
          await database
            .select()
            .from(categories)
            .where(eq(categories.key, "new category"))
        ).length,
        1,
      );

      const before = await read(online.id);
      const transactionId = categoryRace[0].transaction._id;
      await Promise.all([
        repo.updateForUser({
          transactionId,
          userId: "owner",
          updateData: { amount: 2000 },
        }),
        repo.softDeleteForUser({
          transactionId,
          userId: "owner",
          deletedAt: new Date(),
        }),
      ]);
      assert.equal(await read(online.id), before - 1000n);
      const rows = await database
        .select()
        .from(transactions)
        .where(eq(transactions.id, transactionId));
      assert.ok(rows[0].deletedAt);
      const attempts = await Promise.all(
        ["expense-one", "expense-two"].map((idempotencyKey) =>
          repo.create({
            ...input,
            amount: Number(before - 1000n),
            type: "expense",
            idempotencyKey,
          }),
        ),
      );
      assert.equal(attempts.filter((result) => result.transaction).length, 1);
      assert.equal(
        attempts.filter((result) => result.errorType === 400).length,
        1,
      );
      assert.equal(await read(online.id), 0n);
    } finally {
      if (lock) {
        await lock.query("ROLLBACK");
        lock.release();
      }
      if (pool) await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      await admin.end();
    }
  },
);

test(
  "real PostgreSQL: suggested cap is atomic across direct and ledger-checkbox creation, retries stay idempotent",
  { skip: !postgresUrl, timeout: 30000 },
  async () => {
    const dbName = "vaultex_test_" + v7().replaceAll("-", "");
    const admin = new pg.Pool({ connectionString: postgresUrl });
    let pool;
    try {
      await admin.query(`CREATE DATABASE "${dbName}"`);
      const testUrl = new URL(postgresUrl);
      testUrl.pathname = "/" + dbName;
      pool = new pg.Pool({
        connectionString: testUrl.href, options: "-c statement_timeout=10000",
        application_name: dbName, max: 8,
      });
      const database = drizzlePg(pool);
      await migratePg(database, { migrationsFolder: "./drizzle" });
      const { repo, online, cash, input, read } = await fixture(database);
      const seed = await repo.create(input);
      const { createSuggestedTransactionRepository } = await import("../src/repositories/suggested-transaction.js");
      const suggested = createSuggestedTransactionRepository({ database, runDbOperation: dbOperation });
      const fields = {
        userId: "owner", balanceId: online.id, categoryId: seed.transaction.categoryId,
        type: "income", defaultAmount: 300, description: "Recurring",
      };
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, n) => suggested.createForUser({
          ...fields, idempotencyKey: "template-" + n,
        })),
      );
      assert.equal(results.filter(r => r.suggestedTransaction).length, 5);
      const raceInput = {
        ...input, balanceId: cash.id, categoryId: seed.transaction.categoryId,
        amount: 777, idempotencyKey: "checkbox-race", saveAsSuggested: true,
      };
      const race = await Promise.all([
        suggested.createForUser({ ...fields, idempotencyKey: "direct-race" }),
        repo.create(raceInput),
      ]);
      assert.equal(race.filter(r => r.errorCode === "SUGGESTED_TRANSACTION_LIMIT_REACHED").length, 1);
      assert.equal((await suggested.findForUser("owner")).length, 6);
      assert.equal(await read(cash.id), race[1].transaction ? 777n : 0n);
      const retry = await suggested.createForUser({ ...fields, idempotencyKey: "template-0" });
      assert.equal(retry.replay, true);
      if (race[1].transaction) {
        assert.equal((await repo.create(raceInput)).replay, true);
      } else {
        assert.equal((await database.select().from(idempotencyKeys)
          .where(eq(idempotencyKeys.key, "checkbox-race"))).length, 0);
      }
      const sameUse = { userId: "owner", id: retry.suggestedTransaction._id, idempotencyKey: "concurrent-use" };
      const useResults = await Promise.all([repo.createFromSuggested(sameUse), repo.createFromSuggested(sameUse)]);
      assert.equal(useResults.filter(r => r.replay).length, 1);
      assert.equal(useResults[0].transaction._id, useResults[1].transaction._id);
      assert.equal(await read(online.id), 1300n);
      assert.equal((await suggested.deleteForUser({ userId: "owner", id: sameUse.id })).deleted, true);
      assert.equal((await repo.createFromSuggested(sameUse)).transaction._id, useResults[0].transaction._id);
      assert.equal((await repo.createFromSuggested({ ...sameUse, amount: 301 })).errorType, 409);
      assert.equal(await read(online.id), 1300n);
    } finally {
      if (pool) await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      await admin.end();
    }
  },
);

test(
  "real PostgreSQL: occasion idempotency and concurrent membership linking/deletion preserve ledger",
  { skip: !postgresUrl, timeout: 30000 },
  async () => {
    const dbName = "vaultex_test_" + v7().replaceAll("-", "");
    const admin = new pg.Pool({ connectionString: postgresUrl });
    let pool;
    try {
      await admin.query(`CREATE DATABASE "${dbName}"`);
      const testUrl = new URL(postgresUrl);
      testUrl.pathname = "/" + dbName;
      pool = new pg.Pool({ connectionString: testUrl.href,
        options: "-c statement_timeout=10000", application_name: dbName, max: 8 });
      const database = drizzlePg(pool);
      await migratePg(database, { migrationsFolder: "./drizzle" });
      const { repo, online, input, read } = await fixture(database);
      const { createOccasionRepository } = await import("../src/repositories/occasion.js");
      const occasions = createOccasionRepository({ database, runDbOperation: dbOperation });
      const body = {
        userId: "owner", idempotencyKey: "occasion-one",
        occasionName: "Trip", happenedAt: new Date("2026-01-01"),
      };
      const results = await Promise.all([occasions.createForUser(body), occasions.createForUser(body)]);
      assert.equal(results.filter(r=>r.replay).length,1);
      const id = results[0].occasion._id;
      assert.equal(results[1].occasion._id,id);
      const second = await occasions.createForUser({ ...body, idempotencyKey:"occasion-two" });
      const id2 = second.occasion._id;
      const inputWithOccasions = { ...input, occasionIds: [id,id2] };
      const txResults = await Promise.all([
        repo.create(inputWithOccasions), repo.create({ ...inputWithOccasions, occasionIds:[id2,id,id] }),
      ]);
      assert.equal(txResults.filter(r=>r.replay).length,1);
      assert.equal(txResults[0].transaction._id,txResults[1].transaction._id);
      const txn = await repo.create({ ...input,idempotencyKey:"another" });
      const txnId = txn.transaction._id;
      const links = await Promise.all(Array.from({ length:5 },()=>occasions.addEntries({
        userId:"owner",id,transactionIds:[txnId],
      })));
      assert.equal(links.reduce((n,r)=>n+r.addedCount,0),1);
      assert.equal(links.reduce((n,r)=>n+r.alreadyLinkedCount,0),4);
      assert.equal((await occasions.detailForUser({userId:"owner",id,limit:20})).occasion.transactionCount,2);
      const race = await Promise.all([
        occasions.addEntries({userId:"owner",id:id2,transactionIds:[txnId]}),
        occasions.deleteForUser({userId:"owner",id:id2}),
      ]);
      assert.ok(race[0].addedCount === 1 || race[0].errorType === 404);
      assert.equal(race[1].deleted,true);
      assert.equal((await occasions.detailForUser({userId:"owner",id:id2,limit:20})).errorType,404);
      assert.equal((await repo.create(inputWithOccasions)).replay,true);
      assert.equal(await read(online.id),2000n);
      assert.equal((await repo.findForUser({userId:"owner"})).length,2);
    } finally {
      if(pool) await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      await admin.end();
    }
  },
);

test(
  "real PostgreSQL: reimbursements race across receiving balances, safe moves and single reversal",
  { skip: !postgresUrl, timeout: 30000 },
  async () => {
    const dbName = "vaultex_test_" + v7().replaceAll("-", "");
    const admin = new pg.Pool({ connectionString: postgresUrl });
    let pool;
    try {
      await admin.query(`CREATE DATABASE "${dbName}"`);
      const testUrl = new URL(postgresUrl);
      testUrl.pathname = "/" + dbName;
      pool = new pg.Pool({ connectionString: testUrl.href,
        options: "-c statement_timeout=10000", application_name: dbName, max: 8 });
      const database = drizzlePg(pool);
      await migratePg(database, { migrationsFolder: "./drizzle" });
      const { repo,balanceRepo,online,cash,input,read }=await fixture(database);
      const { balance: third }=await balanceRepo.createForUser({userId:"owner",label:"Bank"});
      const { createReimbursementRepository }=await import("../src/repositories/reimbursement.js");
      const reimb=createReimbursementRepository({database,runDbOperation:dbOperation});
      await repo.create(input);
      const expense=await repo.create({...input,type:"expense",idempotencyKey:"expense"});
      const transactionId=expense.transaction._id;
      const base={userId:"owner",transactionId,amount:600,source:"Friend"};
      const race=await Promise.all([
        reimb.createForExpense({...base,balanceId:cash.id,idempotencyKey:"receiving-a"}),
        reimb.createForExpense({...base,balanceId:third.id,idempotencyKey:"receiving-b"}),
      ]);
      assert.equal(race.filter(r=>r.errorCode==="REIMBURSEMENT_EXCEEDS_EXPENSE").length,1);
      assert.equal(race.filter(r=>r.reimbursement).length,1);
      const winner=race.find(r=>r.reimbursement).reimbursement;
      assert.equal(await read(online.id),0n);
      assert.equal(await read(cash.id)+await read(third.id),600n);
      assert.equal((await repo.updateForUser({userId:"owner",transactionId,updateData:{amount:599}})).errorCode,"EXPENSE_BELOW_REIMBURSEMENTS");
      assert.equal((await repo.softDeleteForUser({transactionId,userId:"owner",deletedAt:new Date()})).errorCode,"EXPENSE_HAS_REIMBURSEMENTS");
      const secondInput={...base,balanceId:winner.balanceId===cash.id?third.id:cash.id,amount:400,idempotencyKey:"remaining"};
      const repeats=await Promise.all([reimb.createForExpense(secondInput),reimb.createForExpense(secondInput)]);
      assert.equal(repeats.filter(r=>r.replay).length,1);
      assert.equal(repeats[0].reimbursement._id,repeats[1].reimbursement._id);
      const secondId=repeats[0].reimbursement._id;
      assert.equal((await reimb.findForExpense({userId:"owner",transactionId})).totalReimbursedPaise,1000);
      const deleted=await Promise.all([
        reimb.deleteForExpense({userId:"owner",transactionId,id:secondId}),
        reimb.deleteForExpense({userId:"owner",transactionId,id:secondId}),
      ]);
      assert.equal(deleted.filter(r=>r.errorType===404).length,1);
      assert.equal(deleted.filter(r=>r.totalReimbursedPaise===600).length,1);
      assert.equal(await read(cash.id)+await read(third.id),600n);
      // Two moves racing must serialize or retry with the newly observed old
      // receiving account; exactly one account holds the original credit.
      const moves=await Promise.all([
        reimb.updateForExpense({userId:"owner",transactionId,id:winner._id,balanceId:cash.id}),
        reimb.updateForExpense({userId:"owner",transactionId,id:winner._id,balanceId:third.id}),
      ]);
      assert.ok(moves.every(r=>r.reimbursement));
      const current=(await reimb.findForExpense({userId:"owner",transactionId})).reimbursements[0];
      const other=current.balanceId===cash.id?third.id:cash.id;
      assert.equal(await read(current.balanceId),600n);assert.equal(await read(other),0n);
      // Racing an ordinary spend against reversal: whichever debits first
      // succeeds, the other cannot overdraw the locked balance.
      const spendRace=await Promise.all([
        repo.create({...input,balanceId:current.balanceId,type:"expense",amount:600,idempotencyKey:"spend-refund"}),
        reimb.deleteForExpense({userId:"owner",transactionId,id:winner._id}),
      ]);
      assert.equal(await read(current.balanceId),0n);
      if(spendRace[0].transaction) {
        assert.equal(spendRace[1].errorCode,"INSUFFICIENT_REIMBURSEMENT_BALANCE");
        assert.equal((await reimb.findForExpense({userId:"owner",transactionId})).totalReimbursedPaise,600);
      } else {
        assert.equal(spendRace[0].errorType,400);
        assert.equal(spendRace[1].totalReimbursedPaise,0);
      }
      // Separate original: deletion and creation serialize on its immutable
      // balance, disallowing a credit against a soft-deleted expense.
      await repo.create({...input,idempotencyKey:"fund-next"});
      const next=await repo.create({...input,type:"expense",idempotencyKey:"next-expense"});
      const deleteRace=await Promise.all([
        repo.softDeleteForUser({userId:"owner",transactionId:next.transaction._id,deletedAt:new Date()}),
        reimb.createForExpense({...base,transactionId:next.transaction._id,balanceId:cash.id,idempotencyKey:"delete-race"}),
      ]);
      if(deleteRace[0]===true) assert.equal(deleteRace[1].errorType,404);
      else {
        assert.equal(deleteRace[0].errorCode,"EXPENSE_HAS_REIMBURSEMENTS");
        assert.ok(deleteRace[1].reimbursement);
      }
    } finally {
      if(pool) await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      await admin.end();
    }
  },
);
