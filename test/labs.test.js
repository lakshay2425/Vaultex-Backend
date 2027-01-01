import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createHash } from "node:crypto";
import { createBalanceRepository } from "../src/repositories/balance.js";
import { createLabRepository } from "../src/repositories/lab.js";
import { createTransactionRepository } from "../src/repositories/transaction.js";
import { createUserRepository } from "../src/repositories/user.js";
import { createLabTransactionHandler } from "../src/controllers/lab.js";
import {
  balances,
  labBalances,
  labTransactions,
  transactions,
  users,
} from "../src/schema/postgres.js";
import { dbOperation } from "../src/utilis/advanceFunctions.js";

process.env.NODE_ENV = process.env.NODE_ENV || "test";
const globalErrorHandler = (
  await import("../src/middleware/globalErrorHandler.js")
).default;
const startingLabBalance = 1000000n;
const currentDate = () => new Date().toISOString();

const setup = async (userIds = ["owner", "other"]) => {
  const pg = new PGlite();
  const database = drizzle(pg);
  await migrate(database, { migrationsFolder: "./drizzle" });
  const userRepository = createUserRepository({
    database,
    runDbOperation: dbOperation,
  });
  for (const userId of userIds)
    await userRepository.create({ _id: userId, name: userId });
  return {
    pg,
    database,
    labRepository: createLabRepository({
      database,
      runDbOperation: dbOperation,
    }),
    balanceRepository: createBalanceRepository({
      database,
      runDbOperation: dbOperation,
    }),
    transactionRepository: createTransactionRepository({
      database,
      runDbOperation: dbOperation,
    }),
  };
};

const createLabApp = (labRepository) => {
  const app = express();
  app.use(express.json());
  app.post(
    "/api/labs/transactions",
    (req, _res, next) => {
      req.user = { userId: req.get("X-Test-User") ?? "owner" };
      next();
    },
    createLabTransactionHandler(labRepository),
  );
  app.use(globalErrorHandler);
  return app;
};

const startServer = async (app) => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}/api/labs/transactions`,
  };
};

const postLabTransaction = (
  url,
  { key, category, mode, description, userId, date = currentDate() },
) =>
  fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Idempotency-Key": key,
      ...(userId ? { "X-Test-User": userId } : {}),
      ...(mode ? { "X-Lab-Lock-Mode": mode } : {}),
    },
    body: JSON.stringify({
      amount: 125,
      type: "income",
      date,
      category,
      description,
    }),
  });

test("lab idempotency replays identical requests and rejects changed payloads", async () => {
  const { pg, database, labRepository } = await setup();
  const { server, url } = await startServer(createLabApp(labRepository));
  try {
    const date = currentDate();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        postLabTransaction(url, {
          key: "same-payload",
          category: "Idempotency Lab",
          description: "Same request",
          date,
        }),
      ),
    );
    const bodies = await Promise.all(
      responses.map((response) => response.json()),
    );
    assert.equal(
      responses.filter((response) => response.status === 201).length,
      1,
    );
    assert.equal(
      responses.filter((response) => response.status === 200).length,
      4,
    );
    assert.equal(
      responses.filter(
        (response) => response.headers.get("Idempotency-Replay") === "true",
      ).length,
      4,
    );
    assert.equal(
      new Set(bodies.map((body) => body.data.transactionID)).size,
      1,
    );
    assert.equal(
      await labRepository.getBalanceForUser("owner"),
      Number(startingLabBalance) + 125,
    );
    assert.equal((await database.select().from(labTransactions)).length, 1);

    const otherUserResponse = await postLabTransaction(url, {
      key: "same-payload",
      category: "Idempotency Lab",
      description: "Same request",
      userId: "other",
      date,
    });
    assert.equal(otherUserResponse.status, 201);
    assert.equal(
      (await otherUserResponse.json()).data.transactionData.userId,
      "other",
    );
    assert.equal(
      await labRepository.getBalanceForUser("other"),
      Number(startingLabBalance) + 125,
    );

    const changedPayload = await postLabTransaction(url, {
      key: "same-payload",
      category: "Idempotency Lab",
      description: "Changed description",
      date,
    });
    assert.equal(changedPayload.status, 409);
    assert.equal(
      (await changedPayload.json()).code,
      "IDEMPOTENCY_PAYLOAD_MISMATCH",
    );
    assert.equal(
      await labRepository.getBalanceForUser("owner"),
      Number(startingLabBalance) + 125,
    );

    const invalidMode = await postLabTransaction(url, {
      key: "invalid-mode",
      category: "Concurrency Lab",
      mode: "immediate",
      description: "Invalid lock mode",
    });
    assert.equal(invalidMode.status, 400);

    const wrongLabMode = await postLabTransaction(url, {
      key: "wrong-lab",
      category: "Idempotency Lab",
      mode: "nowait",
      description: "Lock mode not allowed here",
    });
    assert.equal(wrongLabMode.status, 400);
    assert.equal(
      await labRepository.getBalanceForUser("owner"),
      Number(startingLabBalance) + 125,
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await pg.close();
  }
});

test("lab balance wait mode blocks until released and nowait returns its own conflict code", async () => {
  const sqlEngine = new PGlite();
  try {
    const sqlDatabase = drizzle(sqlEngine);
    assert.match(
      sqlDatabase
        .select()
        .from(labBalances)
        .for("update", { noWait: true })
        .toSQL().sql,
      /for update nowait$/i,
    );
  } finally {
    await sqlEngine.close();
  }

  const date = new Date("2026-01-01T00:00:00.000Z");
  const input = {
    userId: "owner",
    idempotencyKey: "controlled-lock",
    amount: 125,
    type: "income",
    date,
    category: "Concurrency Lab",
    description: "Contended request",
  };
  const payloadHash = createHash("sha256")
    .update(
      JSON.stringify([
        input.amount,
        input.type,
        input.date.toISOString(),
        input.category,
        input.description,
      ]),
    )
    .digest("hex");
  let releaseLock;
  const lockReleased = new Promise((resolve) => {
    releaseLock = resolve;
  });
  const existing = {
    id: "019b7d60-0000-7000-8000-000000000001",
    userId: input.userId,
    idempotencyKey: input.idempotencyKey,
    payloadHash,
    category: input.category,
    amount: BigInt(input.amount),
    type: input.type,
    date,
    description: input.description,
  };
  const lockCalls = [];
  const database = {
    transaction: async (callback) =>
      callback({
        select: () => ({
          from: (table) => ({
            where: () => ({
              for: async (strength, options) => {
                lockCalls.push({ strength, options });
                if (options?.noWait)
                  throw Object.assign(new Error("lock not available"), {
                    code: "55P03",
                  });
                await lockReleased;
                return [{ balance: startingLabBalance }];
              },
              then: (resolve, reject) =>
                Promise.resolve(
                  table === labTransactions ? [existing] : [],
                ).then(resolve, reject),
            }),
          }),
        }),
      }),
  };
  const labRepository = createLabRepository({
    database,
    runDbOperation: (operation) => operation(),
  });
  try {
    const nowaitResult = await labRepository.createTransaction({
      ...input,
      lockMode: "nowait",
    });
    assert.equal(nowaitResult.errorCode, "LAB_LOCK_UNAVAILABLE");

    let waitSettled = false;
    const waitResultPromise = labRepository
      .createTransaction({ ...input, lockMode: "wait" })
      .then((result) => {
        waitSettled = true;
        return result;
      });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(waitSettled, false);

    releaseLock();
    const waitResult = await waitResultPromise;
    assert.equal(waitResult.replay, true);
    assert.deepEqual(
      lockCalls.map(({ strength, options }) => [strength, options]),
      [
        ["update", { noWait: true }],
        ["update", undefined],
      ],
    );
  } finally {
    releaseLock();
  }
});

test("NOWAIT lock rejection is exposed with a distinct HTTP error code", async () => {
  const labRepository = {
    createTransaction: async (input) => {
      assert.equal(input.lockMode, "nowait");
      return {
        errorType: 409,
        errorCode: "LAB_LOCK_UNAVAILABLE",
        message: "Lab balance is locked by another request",
      };
    },
  };
  const { server, url } = await startServer(createLabApp(labRepository));
  try {
    const response = await postLabTransaction(url, {
      key: "http-nowait",
      category: "Concurrency Lab",
      mode: "nowait",
      description: "Expose lock rejection",
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "LAB_LOCK_UNAVAILABLE");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("lab hard deletion reverses balances, removes idempotency history, and remains user-scoped", async () => {
  const { pg, database, labRepository, transactionRepository } = await setup();
  try {
    const input = {
      userId: "owner",
      idempotencyKey: "reusable-after-delete",
      amount: 500,
      type: "income",
      date: new Date(),
      category: "Concurrency Lab Seed",
      description: "Seed",
    };
    const created = await labRepository.createTransaction(input);
    assert.equal(created.balancePaise, Number(startingLabBalance) + 500);

    assert.equal(
      await labRepository.deleteTransaction({
        transactionId: created.transaction._id,
        userId: "other",
      }),
      null,
    );
    assert.equal(
      await labRepository.getBalanceForUser("other"),
      Number(startingLabBalance),
    );

    const deleted = await labRepository.deleteTransaction({
      transactionId: created.transaction._id,
      userId: "owner",
    });
    assert.equal(deleted.balancePaise, Number(startingLabBalance));
    const repeated = await labRepository.createTransaction(input);
    assert.equal(repeated.replay, false);
    assert.notEqual(repeated.transaction._id, created.transaction._id);
    assert.equal(repeated.balancePaise, Number(startingLabBalance) + 500);

    const cleared = await labRepository.deleteAllTransactions("owner");
    assert.equal(cleared.deletedCount, 1);
    assert.equal(cleared.balancePaise, Number(startingLabBalance));
    assert.equal((await database.select().from(labTransactions)).length, 0);
    assert.equal((await database.select().from(transactions)).length, 0);
    assert.equal(
      (await transactionRepository.getAnalytics({ userId: "owner" }))[0]
        .totals[0].count,
      0,
    );
  } finally {
    await pg.close();
  }
});

test("free users can create at most three personal balances under concurrent requests", async () => {
  const { pg, database, balanceRepository } = await setup([
    "free-user",
    "paid-user",
  ]);
  try {
    const results = await Promise.all(
      ["Travel", "Savings", "Emergency", "Online"].map((label) =>
        balanceRepository.createForUser({ userId: "free-user", label }),
      ),
    );
    assert.equal(results.filter((result) => result.balance).length, 3);
    assert.equal(
      results.filter(
        (result) => result.errorCode === "PERSONAL_BALANCE_LIMIT_REACHED",
      ).length,
      1,
    );
    assert.equal(
      (
        await database
          .select()
          .from(balances)
          .where(eq(balances.userId, "free-user"))
      ).length,
      3,
    );
    assert.equal(
      await (async () => {
        const [balance] = await database
          .select()
          .from(labBalances)
          .where(eq(labBalances.userId, "free-user"));
        return balance.balance;
      })(),
      startingLabBalance,
    );

    await database
      .update(users)
      .set({ plan: "pro" })
      .where(eq(users.id, "paid-user"));
    const paidResults = await Promise.all(
      ["A", "B", "C", "D"].map((label) =>
        balanceRepository.createForUser({ userId: "paid-user", label }),
      ),
    );
    assert.equal(paidResults.filter((result) => result.balance).length, 4);
  } finally {
    await pg.close();
  }
});
