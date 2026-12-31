import test, { mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { v4, v7, validate, version } from "uuid";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, and, sql } from "drizzle-orm";
import {
  transactions,
  categories,
  idempotencyKeys,
  balances,
  labTransactions,
  labBalances,
  suggestedTransactions,
  occasions,
  occasionEntries,
  reimbursements,
} from "../src/schema/postgres.js";
import { migrateUsers } from "../scripts/migrate-mongo-to-postgres.js";

test("development HTTP API contract, access boundaries, persistence and rate limiting", async (t) => {
  // No production URL or auth service may be reached. The actual app imports this in-memory DB and a synthetic verifier.
  Object.assign(process.env, {
    NODE_ENV: "development",
    BYPASS_AUTH: "false",
    AUTH_URL: "http://127.0.0.1:3001",
    FRONTEND_URL: "http://127.0.0.1:5173",
    DATABASE_URL: "postgresql://unused:unused@127.0.0.1:1/vaultex_test",
  });
  const pg = new PGlite();
  const database = drizzle(pg);
  let server, base;
  let healthFailure = false;
  try {
    await migrate(database, { migrationsFolder: "./drizzle" });
    // Import modules using the same resolved URLs as the app; only the database and JWT verifier are substituted.
    mock.module(new URL("../src/config/postgres.js", import.meta.url).href, {
      namedExports: {
        db: database,
        connectToDatabase: async () => {},
        checkDatabaseConnection: async () => {
          if (healthFailure) throw new Error("sensitive DB error");
          await database.execute(sql`SELECT 1`);
        },
        closeDatabase: () => pg.close(),
      },
    });
    mock.module(new URL("../src/utilis/jwt.js", import.meta.url).href, {
      namedExports: {
        verifyToken: async (token) => {
          if (token === "expired")
            throw new jwt.TokenExpiredError("expired", new Date());
          if (token === "no-sub") return {};
          if (
            ![
              "alice",
              "bob",
              "limited",
              "migrated",
              "unregistered",
              "settings",
              "suggested",
              "occasions",
              "reimbursements",
              "lab-limited",
              "lab-other",
            ].includes(token)
          )
            throw new jwt.JsonWebTokenError("invalid");
          return {
            sub: token,
            userInfo: { userEmail: token + "@example.test" },
          };
        },
      },
    });
    const { default: app } = await import("../app.js");
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = "http://127.0.0.1:" + server.address().port;
    const request = async (
      method,
      path,
      { user, unit = "paise", key, body, mode } = {},
    ) => {
      const headers = {
        ...(user ? { cookie: "token=" + user } : {}),
        ...(unit ? { "X-Vaultex-Money-Unit": unit } : {}),
        ...(key ? { "X-Idempotency-Key": key } : {}),
        ...(mode ? { "X-Lab-Lock-Mode": mode } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      };
      const response = await fetch(base + path, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const type = response.headers.get("content-type") ?? "";
      const payload = type.includes("json")
        ? await response.json()
        : await response.text();
      return {
        status: response.status,
        headers: response.headers,
        body: payload,
      };
    };
    const get = (path, opts) => request("GET", path, opts);
    const post = (path, opts) => request("POST", path, opts);
    const patch = (path, opts) => request("PATCH", path, opts);
    const del = (path, opts) => request("DELETE", path, opts);
    const date = "2025-01-01T00:00:00.000Z";
    const transaction = (overrides = {}) => ({
      amount: 10000,
      type: "income",
      date,
      category: "Salary",
      ...overrides,
    });
    const getOnline = async (user) => {
      const rows = await database
        .select()
        .from(balances)
        .where(and(eq(balances.userId, user), eq(balances.key, "online")));
      return rows[0]?.id;
    };
    const create = async (user, key, data) =>
      post("/api/transactions", {
        user,
        key,
        body: transaction({
          balanceId: (await getOnline(user)) ?? v7(),
          ...data,
        }),
      });
    const createLab = (user, key, data = {}, mode) =>
      post("/api/labs/transactions", {
        user,
        key,
        mode,
        body: {
          amount: 100,
          type: "income",
          date,
          category: "Idempotency Lab",
          ...data,
        },
      });

    await t.test(
      "health, development Swagger UI/OpenAPI JSON and money handshake",
      async () => {
        const health = await get("/health", { unit: null });
        assert.equal(health.status, 200);
        assert.equal(health.body.moneyUnit, "paise");
        assert.equal(health.headers.get("x-vaultex-money-unit"), "paise");
        assert.equal(health.headers.get("cache-control"), "no-store");
        healthFailure = true;
        const unavailable = await get("/health", { unit: null });
        assert.equal(unavailable.status, 503);
        assert.equal(unavailable.headers.get("cache-control"), "no-store");
        assert.equal(unavailable.headers.get("x-vaultex-money-unit"), null);
        assert.deepEqual(unavailable.body, { message: "Service unavailable" });
        healthFailure = false;
        app.locals.shuttingDown = true;
        try {
          assert.equal((await get("/health", { unit: null })).status, 503);
        } finally {
          app.locals.shuttingDown = false;
        }
        assert.equal((await get("/health", { unit: null })).status, 200);
        const ui = await get("/api-docs/");
        assert.equal(ui.status, 200);
        assert.match(ui.body, /Swagger UI/i);
        assert.equal((await get("/api-docs/swagger-ui.css")).status, 200);
        const spec = await get("/api-docs/openapi.json");
        assert.equal(spec.status, 200);
        assert.equal(spec.body.openapi, "3.0.3");
        assert.ok(spec.body.paths["/health"].get.responses["503"]);
        assert.match(spec.body.paths["/api/labs/transactions"].post.responses["429"].description, /80 authenticated requests/);
        assert.ok(spec.body.paths["/api/labs/balance"].get.responses["429"].headers["Retry-After"]);
        assert.deepEqual(
          Object.keys(spec.body.paths).sort(),
          [
            "/health",
            "/api/users/check",
            "/api/users/profile",
            "/api/transactions",
            "/api/transactions/{transactionId}",
            "/api/transactions/{transactionId}/reimbursements",
            "/api/transactions/{transactionId}/reimbursements/{reimbursementId}",
            "/api/occasions",
            "/api/occasions/{occasionId}",
            "/api/occasions/{occasionId}/available-transactions",
            "/api/occasions/{occasionId}/entries",
            "/api/occasions/{occasionId}/entries/{transactionId}",
            "/api/suggested-transactions",
            "/api/suggested-transactions/{suggestedTransactionId}",
            "/api/suggested-transactions/{suggestedTransactionId}/use",
            "/api/analytics",
            "/api/transfers",
            "/api/transfers/{transferId}/reverse",
            "/api/balances",
            "/api/balances/{balanceId}",
            "/api/categories",
            "/api/categories/{categoryId}",
            "/api/labs/balance",
            "/api/labs/transactions",
            "/api/labs/transactions/{labTransactionId}",
          ].sort(),
        );
        assert.equal(
          spec.body.paths["/api/transactions"].post.parameters[0].name,
          "X-Vaultex-Money-Unit",
        );
        assert.equal(
          (await get("/api/transactions", { user: "alice", unit: null }))
            .status,
          409,
        );
        assert.equal(
          (await get("/api/analytics", { user: "alice", unit: "rupees" })).body
            .code,
          "MONEY_UNIT_UPDATE_REQUIRED",
        );
        const rejected = await post("/api/transactions", {
          user: "alice",
          unit: null,
          key: "old-client",
          body: transaction(),
        });
        assert.equal(rejected.status, 409);
        assert.equal((await database.select().from(transactions)).length, 0);
      },
    );
    await t.test(
      "users-only migrated profile has a zero ledger and uses normal idempotency for new transactions",
      async () => {
        const d = new Date(date);
        const sourceUsers = [
          {
            _id: "migrated",
            name: "Migrated profile",
            role: "user",
            plan: "free",
            createdAt: d,
            updatedAt: d,
          },
        ];
        const imported = await migrateUsers({ database, sourceUsers });
        assert.deepEqual(imported.inserted, {
          users: 1,
          balances: 1,
          labBalances: 1,
        });
        const profile = await get("/api/users/check", { user: "migrated" });
        assert.equal(profile.status, 200);
        assert.equal(profile.body.exists, true);
        assert.equal(profile.body.user._id, "migrated");
        assert.equal(profile.body.user.name, "Migrated profile");
        const list = await get("/api/transactions", { user: "migrated" });
        assert.equal(list.status, 200);
        assert.deepEqual(list.body.transactions, []);
        const zero = await get("/api/analytics", { user: "migrated" });
        assert.equal(zero.status, 200);
        assert.deepEqual(zero.body.totals, {
          totalIncome: 0,
          totalExpense: 0,
          totalReimbursedPaise: 0,
          netExpensePaise: 0,
          count: 0,
        });
        assert.deepEqual(zero.body.categoryBreakdown, []);
        const [online] = await database
          .select()
          .from(balances)
          .where(eq(balances.userId, "migrated"));
        assert.equal(online.key, "online");
        assert.equal(online.balance, 0n);
        assert.equal((await database.select().from(idempotencyKeys)).length, 0);
        const first = await create("migrated", "new-key", { amount: 1234 });
        assert.equal(first.status, 201);
        assert.equal(first.body.transactionData.amount, 1234);
        assert.ok(validate(first.body.transactionID));
        assert.equal(version(first.body.transactionID), 7);
        const keys = await database
          .select()
          .from(idempotencyKeys)
          .where(
            and(
              eq(idempotencyKeys.userId, "migrated"),
              eq(idempotencyKeys.key, "new-key"),
            ),
          );
        assert.deepEqual(keys.map((k) => k.type).sort(), [
          "category",
          "transaction",
        ]);
        assert.ok(keys.every((k) => /^[a-f0-9]{64}$/.test(k.hash)));
        const replay = await create("migrated", "new-key", { amount: 1234 });
        assert.equal(replay.status, 200);
        assert.equal(replay.headers.get("idempotency-replay"), "true");
        assert.equal(replay.body.transactionID, first.body.transactionID);
        const conflict = await create("migrated", "new-key", { amount: 999 });
        assert.equal(conflict.status, 409);
        const repeated = await migrateUsers({ database, sourceUsers });
        assert.deepEqual(repeated.inserted, {
          users: 0,
          balances: 0,
          labBalances: 0,
        });
        assert.equal(repeated.perUser[0].onlineBalance.id, online.id);
        assert.equal(repeated.perUser[0].onlineBalance.amountPaise, "1234");
        assert.equal(
          (await get("/api/transactions", { user: "migrated" })).body
            .transactions.length,
          1,
        );
      },
    );
    await t.test(
      "not logged in, invalid/expired tokens, missing subject and own user profile",
      async () => {
        for (const path of [
          "/api/users/check",
          "/api/transactions",
          "/api/analytics",
          "/api/balances",
          "/api/categories",
          "/api/labs/balance",
        ])
          assert.equal((await get(path)).status, 400);
        for (const token of ["invalid", "expired", "no-sub"])
          assert.equal(
            (await get("/api/transactions", { user: token })).status,
            401,
          );
        assert.equal(
          (
            await post("/api/users/profile", {
              user: "alice",
              body: { name: " " },
            })
          ).status,
          400,
        );
        assert.equal(
          (await get("/api/users/check", { user: "alice" })).body.exists,
          false,
        );
        for (const user of ["alice", "bob"]) {
          const response = await post("/api/users/profile", {
            user,
            body: { name: user },
          });
          assert.equal(response.status, 201);
          assert.equal(response.body.user._id, user);
          assert.deepEqual(
            (await get("/api/balances", { user })).body.data.balances,
            [],
          );
          assert.equal(
            (await get("/api/labs/balance", { user })).body.data.balancePaise,
            1000000,
          );
          assert.equal(
            (await post("/api/balances", { user, body: { label: "Online" } }))
              .status,
            201,
          );
          assert.equal(
            (await get("/api/users/check", { user })).body.user._id,
            user,
          );
        }
        assert.equal(
          (
            await post("/api/users/profile", {
              user: "alice",
              body: { name: "Again" },
            })
          ).status,
          409,
        );
        assert.equal((await create("unregistered", "no-profile")).status, 404);
      },
    );
    await t.test("unauthenticated and invalid-token mutations cannot write financial records", async () => {
      const online = await getOnline("alice");
      const [existing] = await database.select().from(transactions);
      const snapshot = () => Promise.all([
        database.select().from(transactions),
        database.select().from(balances),
        database.select().from(categories),
        database.select().from(idempotencyKeys),
      ]);
      const before = await snapshot();
      const mutations = [
        ["POST", "/api/transactions", { key: "unauth-transaction", body: transaction({ balanceId: online }) }],
        ["POST", "/api/balances", { body: { label: "Unauthenticated balance", initialAmount: 100 } }],
        ["POST", "/api/categories", { key: "unauth-category", body: { label: "Unauthenticated category" } }],
        ["PATCH", "/api/balances/" + online, { body: { label: "Unauthorized rename" } }],
        ["PATCH", "/api/transactions/" + existing.id, { body: { amount: 100 } }],
      ];
      for (const [method, path, options] of mutations) {
        const missing = await request(method, path, options);
        assert.equal(missing.status, 400, method + " " + path + " missing auth");
        const invalid = await request(method, path, { ...options, user: "invalid" });
        assert.equal(invalid.status, 401, method + " " + path + " invalid auth");
      }
      assert.deepEqual(await snapshot(), before, "rejected authenticated boundary must not mutate records");
    });
    await t.test(
      "create failure paths, typed idempotency, category reuse and paise",
      async () => {
        assert.equal(
          (
            await post("/api/transactions", {
              user: "alice",
              body: transaction({ balanceId: await getOnline("alice") }),
            })
          ).status,
          400,
        );
        for (const [key, data] of [
          ["fraction", { amount: 12.34 }],
          ["string", { amount: "1234" }],
          ["zero", { amount: 0 }],
          ["negative", { amount: -1 }],
          ["enum", { type: "other" }],
          ["future", { date: "2999-01-01" }],
          ["category", { category: " " }],
          ["description", { description: "x".repeat(501) }],
        ])
          assert.equal((await create("alice", key, data)).status, 400, key);
        const insufficient = await create("alice", "insufficient", {
          type: "expense",
          amount: 1,
        });
        assert.equal(insufficient.status, 400);
        assert.match(insufficient.body.message, /insufficient balance/i);
        assert.equal((await get("/api/transactions", { user: "alice" })).body.transactions.length, 0);
        const [unchangedBalance] = await database.select().from(balances)
          .where(eq(balances.id, await getOnline("alice")));
        assert.equal(unchangedBalance.balance, 0n);
        assert.equal((await database.select().from(idempotencyKeys)
          .where(eq(idempotencyKeys.userId, "alice"))).length, 0);
        const result = await create("alice", "income");
        assert.equal(result.status, 201);
        assert.equal(result.body.transactionData.amount, 10000);
        assert.equal(result.body.transactionData.balance, "Online");
        const firstId = result.body.transactionID;
        const replay = await create("alice", "income", {
          category: " SALARY ",
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.headers.get("idempotency-replay"), "true");
        assert.equal(replay.body.transactionID, firstId);
        const conflict = await create("alice", "income", { amount: 999 });
        assert.equal(conflict.status, 409);
        assert.match(conflict.body.message, /idempotency key reused with different input/i);
        const afterRetries = await get("/api/transactions", { user: "alice" });
        assert.equal(afterRetries.body.transactions.length, 1);
        assert.equal(afterRetries.body.transactions[0].amount, 10000);
        const [afterRetryBalance] = await database.select().from(balances)
          .where(eq(balances.id, await getOnline("alice")));
        assert.equal(afterRetryBalance.balance, 10000n);
        const keys = await database
          .select()
          .from(idempotencyKeys)
          .where(
            and(
              eq(idempotencyKeys.userId, "alice"),
              eq(idempotencyKeys.key, "income"),
            ),
          );
        assert.deepEqual(keys.map((k) => k.type).sort(), [
          "category",
          "transaction",
        ]);
        assert.ok(keys.every((k) => /^[a-f0-9]{64}$/.test(k.hash)));
        const another = await create("alice", "second-income", {
          amount: 1234,
          category: "salary",
        });
        assert.equal(another.status, 201);
        assert.deepEqual(
          (
            await database
              .select()
              .from(idempotencyKeys)
              .where(
                and(
                  eq(idempotencyKeys.userId, "alice"),
                  eq(idempotencyKeys.key, "second-income"),
                ),
              )
          ).map((k) => k.type),
          ["transaction"],
        );
        assert.equal(
          (await create("bob", "income", { amount: 10000 })).status,
          201,
        );
        assert.equal(
          (
            await database
              .select()
              .from(categories)
              .where(eq(categories.userId, "alice"))
          ).length,
          1,
        );
      },
    );
    await t.test(
      "list, filter, analytics, edit/delete, cross-owner protection and no balance drift",
      async () => {
        const expense = await create("alice", "expense", {
          type: "expense",
          amount: 1234,
          category: "Food",
        });
        assert.equal(expense.status, 201);
        const id = expense.body.transactionID;
        const list = await get("/api/transactions", { user: "alice" });
        assert.equal(list.body.transactions.length, 3);
        assert.ok(
          list.body.transactions.every((row) => row.userId === "alice"),
        );
        const other = await get("/api/transactions", { user: "bob" });
        assert.equal(other.body.transactions.length, 1);
        assert.equal(other.body.transactions[0].userId, "bob");
        assert.equal(
          (
            await get("/api/transactions?type=expense&category=FOOD", {
              user: "alice",
            })
          ).body.transactions[0]._id,
          id,
        );
        assert.equal(
          (await get("/api/transactions?type=wrong", { user: "alice" })).status,
          400,
        );
        assert.equal(
          (
            await patch("/api/transactions/" + id, {
              user: "bob",
              body: { amount: 1 },
            })
          ).status,
          404,
        );
        assert.equal(
          (await del("/api/transactions/" + id, { user: "bob" })).status,
          404,
        );
        assert.equal(
          (
            await patch("/api/transactions/not-an-id", {
              user: "alice",
              body: { amount: 1 },
            })
          ).status,
          400,
        );
        for (const invalidId of [
          "f".repeat(24),
          v4(),
          v7().replace(/^(........-....-....-)./, "$1c"),
        ]) {
          assert.equal(
            (
              await patch("/api/transactions/" + invalidId, {
                user: "alice",
                body: { amount: 100 },
              })
            ).status,
            400,
          );
          assert.equal(
            (await del("/api/transactions/" + invalidId, { user: "alice" }))
              .status,
            400,
          );
        }
        const missing = v7();
        assert.equal(
          (await del("/api/transactions/" + missing, { user: "alice" })).status,
          404,
        );
        assert.equal(
          (
            await patch("/api/transactions/" + missing, {
              user: "alice",
              body: { amount: 100 },
            })
          ).status,
          404,
        );
        assert.equal(
          (await patch("/api/transactions/" + id, { user: "alice", body: {} }))
            .status,
          400,
        );
        assert.equal(
          (
            await patch("/api/transactions/" + id, {
              user: "alice",
              body: { amount: -1 },
            })
          ).status,
          400,
        );
        const edit = await patch("/api/transactions/" + id, {
          user: "alice",
          body: { amount: 234, category: "FOOD", description: "Edited" },
        });
        assert.equal(edit.status, 200);
        assert.equal(edit.body.transactionData.amount, 234);
        const analytics = await get("/api/analytics", { user: "alice" });
        assert.deepEqual(analytics.body.totals, {
          totalIncome: 11234,
          totalExpense: 234,
          totalReimbursedPaise: 0,
          netExpensePaise: 234,
          count: 3,
        });
        assert.equal(
          (await get("/api/analytics", { user: "bob" })).body.totals
            .totalIncome,
          10000,
        );
        assert.equal(
          (await del("/api/transactions/" + id, { user: "alice" })).status,
          200,
        );
        assert.equal(
          (await del("/api/transactions/" + id, { user: "alice" })).status,
          404,
        );
        assert.equal(
          (
            await patch("/api/transactions/" + id, {
              user: "alice",
              body: { amount: 100 },
            })
          ).status,
          404,
        );
        const [deleted] = await database
          .select()
          .from(transactions)
          .where(eq(transactions.id, id));
        assert.equal(deleted.amount, 234n);
        assert.ok(deleted.deletedAt);
        assert.equal(
          (await get("/api/transactions", { user: "alice" })).body.transactions
            .length,
          2,
        );
        const net = (
          await database
            .select()
            .from(balances)
            .where(eq(balances.userId, "alice"))
        )[0].balance;
        assert.equal(net, 11234n);
      },
    );
    await t.test(
      "personal balance ownership, allowed limits and cross-balance idempotency",
      async () => {
        const online = await getOnline("alice");
        const bob = await getOnline("bob");
        assert.equal(
          (await create("alice", "missing", { balanceId: undefined })).status,
          400,
        );
        assert.equal(
          (await create("alice", "malformed", { balanceId: "bad" })).status,
          400,
        );
        assert.equal(
          (await create("alice", "foreign", { balanceId: bob })).status,
          404,
        );
        const added = await post("/api/balances", {
          user: "alice",
          body: { label: "Cash" },
        });
        assert.equal(added.status, 201);
        const cash = added.body.data.balance.id;
        assert.equal(added.body.data.balance.balance, 0);
        assert.equal(
          (
            await post("/api/balances", {
              user: "alice",
              body: { label: "Cash" },
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await post("/api/balances", {
              user: "alice",
              body: { label: "Travel" },
            })
          ).status,
          201,
        );
        const over = await post("/api/balances", {
          user: "alice",
          body: { label: "Extra" },
        });
        assert.equal(over.status, 409);
        assert.equal(over.body.code, "PERSONAL_BALANCE_LIMIT_REACHED");
        const owned = await get("/api/balances", { user: "alice" });
        assert.equal(owned.body.data.balances.length, 3);
        assert.ok(
          owned.body.data.balances.every((row) => row.userId === "alice"),
        );
        const result = await create("alice", "cash-key", {
          balanceId: cash,
          amount: 1234,
        });
        assert.equal(result.status, 201);
        assert.equal(result.body.balancePaise, 1234);
        assert.equal(result.body.transactionData.balanceId, cash);
        assert.equal(result.body.transactionData.balance, "Cash");
        assert.equal(
          (await create("alice", "cash-key", { balanceId: cash, amount: 1234 }))
            .status,
          200,
        );
        assert.equal(
          (
            await create("alice", "cash-key", {
              balanceId: online,
              amount: 1234,
            })
          ).status,
          409,
        );
        const [a] = await database
          .select()
          .from(balances)
          .where(eq(balances.id, online));
        assert.equal(a.balance, 11234n);
        const before = await get("/api/balances", { user: "bob" });
        assert.equal(before.body.data.balances.length, 1);
      },
    );
    await t.test(
      "lab routes stay isolated and return correct codes and no-content deletes",
      async () => {
        const initial = (await get("/api/labs/balance", { user: "alice" })).body
          .data.balancePaise;
        assert.equal(initial, 1000000);
        assert.equal(
          (await createLab("alice", "bad-category", { category: "salary" }))
            .status,
          400,
        );
        assert.equal(
          (await createLab("alice", "bad-mode", {}, "nowait")).status,
          400,
        );
        assert.equal(
          (
            await createLab(
              "alice",
              "bad-mode-2",
              { category: "Concurrency Lab" },
              "fast",
            )
          ).status,
          400,
        );
        assert.equal((await createLab("alice", undefined)).status, 400);
        const lab = await createLab("alice", "lab", { amount: 234 });
        assert.equal(lab.status, 201);
        const id = lab.body.data.transactionID;
        const replay = await createLab("alice", "lab", { amount: 234 });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.data.transactionID, id);
        assert.equal(replay.headers.get("idempotency-replay"), "true");
        const conflict = await createLab("alice", "lab", {
          amount: 234,
          description: "different",
        });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.code, "IDEMPOTENCY_PAYLOAD_MISMATCH");
        assert.equal(
          (
            await createLab(
              "alice",
              "wait",
              { category: "Concurrency Lab", type: "expense" },
              "wait",
            )
          ).status,
          201,
        );
        assert.equal(
          (
            await createLab(
              "alice",
              "nowait",
              { category: "Concurrency Lab", type: "expense" },
              "nowait",
            )
          ).status,
          201,
        );
        assert.equal(
          (await del("/api/labs/transactions/" + id, { user: "bob" })).status,
          404,
        );
        const removed = await del("/api/labs/transactions/" + id, {
          user: "alice",
        });
        assert.equal(removed.status, 204);
        assert.equal(removed.body, "");
        assert.equal(
          (await del("/api/labs/transactions/" + id, { user: "alice" })).status,
          404,
        );
        assert.equal(
          (await createLab("alice", "lab", { amount: 234 })).status,
          201,
        );
        const reset = await del("/api/labs/transactions", { user: "alice" });
        assert.equal(reset.status, 204);
        assert.equal(reset.body, "");
        assert.equal(
          (await del("/api/labs/transactions", { user: "alice" })).status,
          204,
        );
        assert.equal(
          (await get("/api/labs/balance", { user: "alice" })).body.data
            .balancePaise,
          initial,
        );
        assert.equal(
          (await get("/api/labs/balance", { user: "bob" })).body.data
            .balancePaise,
          1000000,
        );
        assert.equal(
          (
            await database
              .select()
              .from(labTransactions)
              .where(eq(labTransactions.userId, "alice"))
          ).length,
          0,
        );
        const [b] = await database
          .select()
          .from(labBalances)
          .where(eq(labBalances.userId, "alice"));
        assert.equal(b.balance, 1000000n);
        assert.ok(
          (
            await get("/api/transactions", { user: "alice" })
          ).body.transactions.every((row) => !row.category.includes("Lab")),
        );
        assert.equal(
          (await get("/api/analytics", { user: "alice" })).body.totals
            .totalIncome,
          12468,
        );
      },
    );
    await t.test("reimbursements: ownership, cumulative cap, credits, edit/move/delete and gross/net ledger integrity", async () => {
      const user = "reimbursements";
      assert.equal((await post("/api/users/profile",{user,body:{name:user}})).status,201);
      const makeBalance = async (label,initialAmount) =>
        (await post("/api/balances",{user,body:{label,initialAmount}})).body.data.balance.id;
      const spend = await makeBalance("Spending",500000);
      const receiveA = await makeBalance("Bank",0);
      const receiveB = await makeBalance("Wallet",0);
      const categoryId = (await post("/api/categories",{user,key:"ticket-cat",body:{label:"Tickets"}})).body.data.category.id;
      const occ = (await post("/api/occasions",{user,key:"reimb-trip",body:{occasionName:"Cinema",happenedAt:"2026-01-01"}})).body.data.occasion;
      const transactionRequest = (key,body) => post("/api/transactions",{user,key,body:{
        balanceId:spend,categoryId,type:"expense",amount:300000,date,...body,
      }});
      const expense = await transactionRequest("expense",{occasionIds:[occ._id]});
      assert.equal(expense.status,201);
      const expenseId=expense.body.transactionID;
      const path="/api/transactions/"+expenseId+"/reimbursements";
      const detail=(id)=>path+"/"+id;
      const aBody={balanceId:receiveA,amount:100000,source:"Friend A"};
      const bBody={balanceId:receiveB,amount:100000,source:"Friend B"};
      const create=(key,body=aBody,owner=user,endpoint=path)=>post(endpoint,{user:owner,key,body});
      const list=async()=>(await get(path,{user})).body.data;
      const readBalances=async()=>Object.fromEntries((await get("/api/balances",{user})).body.data.balances.map(b=>[b.id,b.balance]));
      const [foreignTxn]=await database.select().from(transactions).where(eq(transactions.userId,"alice"));
      const foreignPath="/api/transactions/"+foreignTxn.id+"/reimbursements";
      const foreignBalance=await getOnline("alice");
      assert.equal((await get(path)).status,400);
      assert.equal((await post(path,{key:"missing-auth",body:aBody})).status,400);
      assert.equal((await create("expired",aBody,"expired")).status,401);
      assert.equal((await create("foreign-expense",aBody,user,foreignPath)).status,404);
      assert.equal((await create("foreign-balance",{...aBody,balanceId:foreignBalance})).status,404);
      assert.equal((await create("missing-balance",{...aBody,balanceId:v7()})).status,404);
      assert.equal((await create("invalid-balance",{...aBody,balanceId:"bad"})).status,400);
      assert.equal((await create("invalid-expense",aBody,user,"/api/transactions/bad/reimbursements")).status,400);
      assert.equal((await create("missing-expense",aBody,user,"/api/transactions/"+v7()+"/reimbursements")).status,404);
      assert.equal((await create("negative",{...aBody,amount:-1})).status,400);
      assert.equal((await create("zero",{...aBody,amount:0})).status,400);
      assert.equal((await create("fraction",{...aBody,amount:1.5})).status,400);
      assert.equal((await create("empty-source",{...aBody,source:" "})).status,400);
      assert.equal((await post(path,{user,body:aBody})).status,400);
      assert.equal((await create("over-limit",{...aBody,amount:300001})).body.code,"REIMBURSEMENT_EXCEEDS_EXPENSE");
      assert.deepEqual(await readBalances(),{[spend]:200000,[receiveA]:0,[receiveB]:0});
      assert.deepEqual(await list(),{reimbursements:[],grossExpensePaise:300000,totalReimbursedPaise:0,netExpensePaise:300000});
      const income=(await get("/api/transactions",{user})).body.transactions.find(t=>t.type==="income");
      assert.equal((await create("income",aBody,user,"/api/transactions/"+income._id+"/reimbursements")).status,400);
      const a=await create("a");
      assert.equal(a.status,201);
      const aId=a.body.data.reimbursement._id;
      assert.equal(a.body.data.reimbursement.balance,"Bank");
      assert.equal(a.body.data.netExpensePaise,200000);
      const aReplay=await create("a");
      assert.equal(aReplay.status,200);
      assert.equal(aReplay.headers.get("Idempotency-Replay"),"true");
      assert.equal(aReplay.body.data.reimbursement._id,aId);
      assert.equal((await create("a",{...aBody,amount:100001})).status,409);
      const b=await create("b",bBody);
      assert.equal(b.status,201);
      const bId=b.body.data.reimbursement._id;
      assert.equal((await list()).totalReimbursedPaise,200000);
      assert.equal((await create("cumulative",{...aBody,amount:100001})).body.code,"REIMBURSEMENT_EXCEEDS_EXPENSE");
      assert.equal((await database.select().from(idempotencyKeys).where(eq(idempotencyKeys.key,"cumulative"))).length,0);
      assert.deepEqual(await readBalances(),{[spend]:200000,[receiveA]:100000,[receiveB]:100000});
      assert.equal((await patch(detail(aId),{body:{source:"No auth"}})).status,400);
      assert.equal((await del(detail(aId))).status,400);
      assert.equal((await patch(detail(aId),{user:"alice",body:{amount:1}})).status,404);
      assert.equal((await del(detail(aId),{user:"alice"})).status,404);
      assert.equal((await patch(detail("bad"),{user,body:{amount:1}})).status,400);
      assert.equal((await patch(detail(v7()),{user,body:{amount:1}})).status,404);
      assert.equal((await del(detail(v7()),{user})).status,404);
      assert.equal((await patch(detail(aId),{user,body:{balanceId:foreignBalance}})).status,404);
      assert.equal((await patch(detail(aId),{user,body:{amount:200001}})).body.code,"REIMBURSEMENT_EXCEEDS_EXPENSE");
      assert.equal((await patch("/api/transactions/"+expenseId,{user,body:{amount:199999}})).body.code,"EXPENSE_BELOW_REIMBURSEMENTS");
      assert.equal((await del("/api/transactions/"+expenseId,{user})).body.code,"EXPENSE_HAS_REIMBURSEMENTS");
      const edited=await patch(detail(aId),{user,body:{amount:110000,source:"Friend A revised",balanceId:receiveB}});
      assert.equal(edited.status,200);
      assert.equal(edited.body.data.reimbursement.balanceId,receiveB);
      assert.equal(edited.body.data.netExpensePaise,90000);
      assert.equal((await create("a")).body.data.reimbursement._id,aId);
      assert.equal((await create("a")).status,200);
      assert.deepEqual(await readBalances(),{[spend]:200000,[receiveA]:0,[receiveB]:210000});
      const gross=(await get("/api/transactions",{user})).body.transactions.find(t=>t._id===expenseId);
      assert.equal(gross.amount,300000); assert.equal(gross.totalReimbursedPaise,210000); assert.equal(gross.netExpensePaise,90000);
      const occDetail=(await get("/api/occasions/"+occ._id,{user})).body.data;
      assert.equal(occDetail.occasion.totalExpensePaise,300000);
      assert.equal(occDetail.occasion.totalReimbursedPaise,210000);
      assert.equal(occDetail.occasion.netExpensePaise,90000);
      assert.equal(occDetail.transactions[0].totalReimbursedPaise,210000);
      const analytics=(await get("/api/analytics",{user})).body.totals;
      assert.equal(analytics.totalIncome,500000);
      assert.equal(analytics.totalExpense,300000);
      assert.equal(analytics.totalReimbursedPaise,210000);
      assert.equal(analytics.netExpensePaise,90000);
      assert.equal(analytics.count,2);
      // Spend credited funds, so reversing or moving too much is forbidden.
      assert.equal((await transactionRequest("spent-refund",{balanceId:receiveB,amount:150000})).status,201);
      assert.equal((await del(detail(bId),{user})).body.code,"INSUFFICIENT_REIMBURSEMENT_BALANCE");
      assert.equal((await patch(detail(aId),{user,body:{balanceId:receiveA}})).body.code,"INSUFFICIENT_REIMBURSEMENT_BALANCE");
      assert.equal((await patch(detail(aId),{user,body:{amount:40000}})).body.code,"INSUFFICIENT_REIMBURSEMENT_BALANCE");
      assert.equal((await list()).totalReimbursedPaise,210000);
      assert.deepEqual(await readBalances(),{[spend]:200000,[receiveA]:0,[receiveB]:60000});
      // Successful same-balance reduction debits only the difference.
      assert.equal((await patch(detail(aId),{user,body:{amount:100000}})).status,200);
      assert.deepEqual(await readBalances(),{[spend]:200000,[receiveA]:0,[receiveB]:50000});
      assert.equal((await transactionRequest("top-up-refund",{balanceId:receiveB,type:"income",amount:150000})).status,201);
      const deleted=await del(detail(bId),{user});
      assert.equal(deleted.status,200);assert.equal(deleted.body.data.totalReimbursedPaise,100000);
      assert.equal((await del(detail(bId),{user})).status,404);
      assert.equal((await create("b",bBody)).body.code,"REIMBURSEMENT_ALREADY_DELETED");
      assert.equal((await list()).reimbursements.length,1);
      assert.deepEqual(await readBalances(),{[spend]:200000,[receiveA]:0,[receiveB]:100000});
      // Move active credit to the unused receiving account, delete to zero.
      assert.equal((await patch(detail(aId),{user,body:{balanceId:receiveA}})).status,200);
      assert.equal((await del("/api/balances/"+receiveA,{user})).body.code,"BALANCE_HAS_REFERENCES");
      assert.equal((await del(detail(aId),{user})).status,200);
      assert.equal((await del("/api/balances/"+receiveA,{user})).body.code,"BALANCE_HAS_REFERENCES");
      assert.deepEqual(await readBalances(),{[spend]:200000,[receiveA]:0,[receiveB]:0});
      assert.equal((await list()).totalReimbursedPaise,0);
      assert.equal((await del("/api/transactions/"+expenseId,{user})).status,200);
      assert.equal((await get(path,{user})).status,404);
      assert.equal((await create("a")).body.code,"REIMBURSEMENT_ALREADY_DELETED");
      assert.deepEqual(await readBalances(),{[spend]:500000,[receiveA]:0,[receiveB]:0});
      const history=await database.select().from(reimbursements).where(eq(reimbursements.userId,user));
      assert.equal(history.length,2);assert.ok(history.every(row=>row.deletedAt));
    });

    await t.test("occasions: owned CRUD, large paginated memberships, search, atomic linking and ledger isolation", async () => {
      const user = "occasions";
      const path = "/api/occasions";
      const payload = { occasionName: "Movie outing", happenedAt: "2026-01-01", description: "Tickets" };
      assert.equal((await get(path)).status, 400);
      assert.equal((await post(path, { user: "expired", key: "bad", body: payload })).status, 401);
      assert.equal((await post("/api/users/profile", { user, body: { name: user } })).status, 201);
      const makeOccasion = (key, body = payload, owner = user) => post(path, { user: owner, key, body });
      assert.equal((await makeOccasion("no-profile", payload, "unregistered")).status, 404);
      assert.equal((await makeOccasion("invalid-date", { ...payload, happenedAt: "2026-02-30" })).status, 400);
      assert.equal((await makeOccasion("invalid-name", { ...payload, occasionName: "" })).status, 400);
      assert.equal((await post(path, { user, body: payload })).status, 400);
      const first = await makeOccasion("first");
      assert.equal(first.status, 201);
      const a = first.body.data.occasion;
      assert.equal(a.transactionCount, 0);
      assert.equal(a.totalExpensePaise, 0);
      assert.equal((await makeOccasion("first")).status, 200);
      assert.equal((await makeOccasion("first", { ...payload, occasionName: "Different" })).status, 409);
      const b = (await makeOccasion("second")).body.data.occasion;
      const foreign = (await makeOccasion("foreign", payload, "alice")).body.data.occasion;
      const detail = path + "/" + a._id;
      const bDetail = path + "/" + b._id;
      const foreignDetail = path + "/" + foreign._id;
      assert.equal((await get(detail, { user: "alice" })).status, 404);
      assert.equal((await patch(detail, { user: "alice", body: { occasionName: "Oops" } })).status, 404);
      assert.equal((await del(detail, { user: "alice" })).status, 404);
      assert.equal((await get(path + "/malformed", { user })).status, 400);
      assert.equal((await get(path + "/"+v7(), { user })).status, 404);
      assert.equal((await get(path + "?limit=51", { user })).status, 400);
      assert.equal((await get(path + "?cursor=invalid", { user })).status, 400);
      assert.equal((await patch(detail, { user, body: { occasionName: "Weekend", happenedAt: "2026-01-02", description: "" } })).status, 200);
      assert.equal((await get(detail, { user })).body.data.occasion.description, null);
      // More than 20 occasions; pagination never returns duplicates or foreign rows.
      for (let n=0; n<21; n++) assert.equal((await makeOccasion("extra-"+n, { ...payload, occasionName: "Extra "+n })).status, 201);
      const list = (await get(path, { user })).body.data;
      assert.equal(list.occasions.length, 20); assert.equal(list.hasMore, true);
      const rest = (await get(path + "?cursor="+list.nextCursor, { user })).body.data;
      assert.equal(rest.occasions.length, 3); assert.equal(rest.hasMore, false);
      assert.equal(new Set([...list.occasions, ...rest.occasions].map(o=>o._id)).size, 23);

      const balanceId = (await post("/api/balances", { user, body: { label: "Wallet", initialAmount: 1000000 } })).body.data.balance.id;
      const categoryId = (await post("/api/categories", { user, key: "movie-category", body: { label: "Movie" } })).body.data.category.id;
      const createEntry = (key, changes = {}) => post("/api/transactions", { user, key, body: {
        balanceId, categoryId, amount: 1000, type: "expense", date, description: "Cinema", ...changes,
      } });
      const invalidLink = await createEntry("invalid-occasion", { occasionIds: [foreign._id] });
      assert.equal(invalidLink.status, 404);
      const linked = await createEntry("with-occasion", { occasionIds: [a._id, b._id, a._id] });
      assert.equal(linked.status, 201);
      const txnId = linked.body.transactionID;
      assert.equal((await createEntry("with-occasion", { occasionIds: [b._id, a._id] })).status, 200);
      assert.equal((await createEntry("with-occasion", { occasionIds: [b._id] })).status, 409);
      const baseline = (await get("/api/balances", { user })).body.data.balances[0].balance;
      const own = await createEntry("plain-entry", { description: "Metro before film" });
      assert.equal(own.status, 201);
      const ownId = own.body.transactionID;
      const [foreignTxn] = await database.select().from(transactions).where(eq(transactions.userId, "alice"));
      const add = (id, ids, owner=user) => post(path + "/" + id + "/entries", { user: owner, body: { transactionIds: ids } });
      assert.equal((await add(a._id, ["bad"])).status, 400);
      assert.equal((await add(a._id, [ownId, foreignTxn.id])).status, 404);
      assert.equal((await add(a._id, [ownId, v7()])).status, 404);
      assert.equal((await add(foreign._id, [ownId])).status, 404);
      assert.equal((await add(a._id, [txnId], "alice")).status, 404);
      assert.equal((await get(detail, { user })).body.data.occasion.transactionCount, 1);
      const available = (await get(detail + "/available-transactions?query=metro", { user })).body.data;
      assert.deepEqual(available.transactions.map(t=>t._id), [ownId]);
      assert.equal((await get(foreignDetail + "/available-transactions", { user })).status, 404);
      assert.equal((await add(a._id, [ownId, txnId, ownId])).body.data.addedCount, 1);
      assert.equal((await add(a._id, [ownId, txnId])).body.data.alreadyLinkedCount, 2);
      assert.equal((await get(detail + "/available-transactions?query=metro", { user })).body.data.transactions.length, 0);
      assert.deepEqual((await get(bDetail + "/available-transactions?query=metro", { user })).body.data.transactions.map(t=>t._id), [ownId]);
      assert.equal((await add(b._id, [ownId])).status, 200);
      assert.equal((await del(detail + "/entries/" + foreignTxn.id, { user })).status, 404);
      const afterLinks = (await get("/api/balances", { user })).body.data.balances[0].balance;
      assert.equal(afterLinks, baseline - 1000);
      // Seed 52 additional real entries through the normal repository, avoiding
      // the HTTP rate limiter which is unrelated to the pagination assertion.
      const { createTransactionRepository } = await import("../src/repositories/transaction.js");
      const { dbOperation } = await import("../src/utilis/advanceFunctions.js");
      const repo = createTransactionRepository({ database, runDbOperation: dbOperation });
      const ids = [];
      for (let n=0; n<52; n++) {
        const entry = await repo.create({ userId: user, balanceId, categoryId, amount: 100,
          type: "expense", date: new Date(date), idempotencyKey: "bulk-"+n, description: "Bulk film" });
        ids.push(entry.transaction._id);
      }
      const selectable = (await get(detail + "/available-transactions?query=bulk&limit=50", { user })).body.data;
      assert.equal(selectable.transactions.length, 50); assert.equal(selectable.hasMore, true);
      const next = (await get(detail + "/available-transactions?query=bulk&limit=50&cursor="+selectable.nextCursor, { user })).body.data;
      assert.equal(next.transactions.length, 2); assert.equal(next.hasMore, false);
      assert.equal((await add(a._id, ids)).body.data.addedCount, 52);
      const detailPage = (await get(detail + "?limit=50", { user })).body.data;
      assert.equal(detailPage.occasion.transactionCount, 54);
      assert.equal(detailPage.occasion.totalExpensePaise, 7200);
      assert.equal(detailPage.occasion.totalIncomePaise, 0);
      assert.equal(detailPage.transactions.length, 50);
      const detailRest = (await get(detail + "?limit=50&cursor="+detailPage.nextCursor, { user })).body.data;
      assert.equal(detailRest.transactions.length, 4);
      assert.equal(detailRest.occasion.totalExpensePaise, 7200);
      assert.equal(new Set([...detailPage.transactions,...detailRest.transactions].map(t=>t._id)).size,54);
      // Soft-deletion excludes a linked record without deleting the membership.
      assert.equal((await del("/api/transactions/"+ownId, { user })).status, 200);
      assert.equal((await get(detail,{user})).body.data.occasion.totalExpensePaise, 6200);
      assert.equal((await add(a._id,[ownId])).status,404);
      assert.equal((await del(detail + "/entries/" + ownId,{user})).status,204);
      assert.equal((await del(detail + "/entries/" + ownId,{user})).status,204);
      assert.equal((await del(detail + "/entries/" + txnId,{user})).status,204);
      const financialBefore = (await get("/api/balances",{user})).body.data.balances[0].balance;
      const analyticsBefore = await get("/api/analytics",{user});
      assert.equal((await del(detail,{user})).status,204);
      assert.equal((await get(detail,{user})).status,404);
      assert.equal((await makeOccasion("first")).status,409);
      assert.equal((await createEntry("with-occasion",{occasionIds:[a._id,b._id]})).status,200);
      assert.equal((await get(bDetail,{user})).body.data.occasion.transactionCount,1);
      assert.equal((await get("/api/balances",{user})).body.data.balances[0].balance,financialBefore);
      assert.deepEqual((await get("/api/analytics",{user})).body,analyticsBefore.body);
      assert.equal((await database.select().from(occasionEntries).where(eq(occasionEntries.occasionId,a._id))).length,0);
      assert.equal((await database.select().from(occasions).where(eq(occasions.userId,user))).length,22);
    });

    await t.test("suggested transactions: template CRUD, ownership, cap, idempotency and ledger use", async () => {
      const user = "suggested";
      const path = "/api/suggested-transactions";
      assert.equal((await get(path)).status, 400);
      assert.equal((await post(path, { user: "expired", key: "bad", body: {} })).status, 401);
      assert.equal((await post("/api/users/profile", { user, body: { name: user } })).status, 201);
      const newBalance = await post("/api/balances", { user, body: { label: "Wallet", initialAmount: 10000 } });
      const balanceId = newBalance.body.data.balance.id;
      const newCategory = await post("/api/categories", { user, key: "metro-cat", body: { label: "Metro" } });
      const categoryId = newCategory.body.data.category.id;
      const spareBalance = (await post("/api/balances", { user, body: { label: "Spare" } })).body.data.balance.id;
      const spareCategory = (await post("/api/categories", { user, key: "spare-cat", body: { label: "Spare" } })).body.data.category.id;
      const otherBalance = await getOnline("alice");
      const [otherCategory] = await database.select().from(categories).where(eq(categories.userId, "alice"));
      const [otherTransaction] = await database.select().from(transactions).where(eq(transactions.userId, "alice"));
      const input = { balanceId, categoryId, type: "expense", defaultAmount: 4800, description: "Metro fare" };
      const createTemplate = (key, body = input) => post(path, { user, key, body });
      const list = async () => (await get(path, { user })).body.data.suggestedTransactions;
      const readBalance = async () => (await get("/api/balances", { user })).body.data.balances.find(b => b.id === balanceId).balance;
      assert.equal((await list()).length, 0);
      assert.equal((await createTemplate("bad-balance", { ...input, balanceId: "bad" })).status, 400);
      assert.equal((await createTemplate("missing-balance", { ...input, balanceId: v7() })).status, 404);
      assert.equal((await createTemplate("foreign-balance", { ...input, balanceId: otherBalance })).status, 404);
      assert.equal((await createTemplate("foreign-category", { ...input, categoryId: otherCategory.id })).status, 404);
      assert.equal((await createTemplate("invalid-source", { transactionId: "bad" })).status, 400);
      assert.equal((await createTemplate("missing-source", { transactionId: v7() })).status, 404);
      assert.equal((await createTemplate("foreign-source", { transactionId: otherTransaction.id })).status, 404);
      assert.equal((await createTemplate("invalid-amount", { ...input, defaultAmount: 0 })).status, 400);
      assert.equal((await post(path, { user, body: input })).status, 400);
      const created = await createTemplate("first");
      assert.equal(created.status, 201);
      const template = created.body.data.suggestedTransaction;
      const detail = path + "/" + template._id;
      assert.equal(template.defaultAmount, 4800);
      assert.equal(await readBalance(), 10000);
      assert.equal((await createTemplate("first")).status, 200);
      assert.equal((await createTemplate("first", { ...input, defaultAmount: 4700 })).status, 409);
      assert.deepEqual((await get(path, { user: "alice" })).body.data.suggestedTransactions, []);
      assert.equal((await patch(detail, { user: "alice", body: { defaultAmount: 100 } })).status, 404);
      assert.equal((await del(detail, { user: "alice" })).status, 404);
      assert.equal((await post(detail + "/use", { user: "alice", key: "foreign", body: {} })).status, 404);
      assert.equal((await patch(detail, { user, body: { balanceId: otherBalance } })).status, 404);
      assert.equal((await patch(detail, { user, body: { categoryId: otherCategory.id } })).status, 404);
      assert.equal((await patch(path + "/bad", { user, body: { defaultAmount: 100 } })).status, 400);
      const use = (key, body = {}) => post(detail + "/use", { user, key, body });
      const same = await use("use-default");
      assert.equal(same.status, 201);
      assert.equal(same.body.transactionData.amount, 4800);
      assert.ok(Math.abs(Date.now() - Date.parse(same.body.transactionData.date)) < 60000);
      assert.equal(await readBalance(), 5200);
      const changed = await use("use-override", { amount: 2000 });
      assert.equal(changed.status, 201);
      assert.equal(changed.body.transactionData.amount, 2000);
      assert.equal(await readBalance(), 3200);
      assert.equal((await list())[0].defaultAmount, 4800);
      assert.equal((await use("insufficient")).status, 400);
      assert.equal((await use("invalid-override", { amount: -1 })).status, 400);
      assert.equal(await readBalance(), 3200);
      assert.equal((await patch(detail, { user, body: { defaultAmount: 3000, description: null } })).status, 200);
      assert.equal((await list())[0].description, null);
      assert.equal((await use("use-default")).body.transactionID, same.body.transactionID);
      assert.equal((await use("use-default", { amount: 4800 })).status, 409);
      // Copy an existing owned transaction (including its original default).
      const copied = await createTemplate("from-owned", { transactionId: same.body.transactionID });
      assert.equal(copied.status, 201);
      assert.equal(copied.body.data.suggestedTransaction.defaultAmount, 4800);
      const fromCheckbox = await post("/api/transactions", { user, key: "checkbox", body: {
        balanceId, categoryId, amount: 100, type: "income", date, description: "Saved", saveAsSuggested: true,
      } });
      assert.equal(fromCheckbox.status, 201);
      assert.equal((await list()).length, 3);
      const spare = await createTemplate("spare", { ...input, balanceId: spareBalance, categoryId: spareCategory });
      assert.equal(spare.status, 201);
      assert.equal((await del("/api/balances/" + spareBalance, { user })).body.code, "BALANCE_HAS_REFERENCES");
      assert.equal((await del("/api/categories/" + spareCategory, { user })).body.code, "CATEGORY_HAS_REFERENCES");
      for (let n = 0; n < 2; n++) assert.equal((await createTemplate("fill-" + n)).status, 201);
      assert.equal((await list()).length, 6);
      assert.equal((await createTemplate("over-limit")).body.code, "SUGGESTED_TRANSACTION_LIMIT_REACHED");
      assert.equal((await createTemplate("first")).status, 200);
      const checkboxBody = { balanceId, categoryId, amount: 100, type: "income", date, description: "Saved", saveAsSuggested: true };
      const before = await readBalance();
      assert.equal((await post("/api/transactions", { user, key: "at-cap", body: checkboxBody })).body.code, "SUGGESTED_TRANSACTION_LIMIT_REACHED");
      assert.equal(await readBalance(), before);
      assert.equal((await post("/api/transactions", { user, key: "checkbox", body: checkboxBody })).status, 200);
      assert.equal((await post("/api/transactions", { user, key: "checkbox", body: { ...checkboxBody, saveAsSuggested: false } })).status, 409);
      assert.equal((await list()).length, 6);
      // The normal non-template create is still available at capacity.
      const plain = await post("/api/transactions", { user, key: "plain-at-cap", body: {
        ...checkboxBody, saveAsSuggested: false,
      } });
      assert.equal(plain.status, 201);
      assert.equal((await list()).length, 6);
      // Soft-deleted source transactions cannot produce new templates.
      assert.equal((await del("/api/transactions/" + plain.body.transactionID, { user })).status, 200);
      assert.equal(await readBalance(), before);
      assert.equal((await del(detail, { user })).status, 204);
      assert.equal((await use("use-default")).body.transactionID, same.body.transactionID);
      assert.equal((await use("new-key-after-delete")).status, 404);
      assert.equal((await createTemplate("deleted-source", { transactionId: plain.body.transactionID })).status, 404);
      assert.equal((await createTemplate("first")).status, 409);
      assert.equal((await del(detail, { user })).status, 404);
      assert.equal((await del(path + "/" + spare.body.data.suggestedTransaction._id, { user })).status, 204);
      assert.equal((await del("/api/balances/" + spareBalance, { user })).status, 204);
      assert.equal((await del("/api/categories/" + spareCategory, { user })).status, 204);
      const active = await database.select().from(suggestedTransactions).where(eq(suggestedTransactions.userId, user));
      assert.equal(active.length, 4);
      assert.equal(await readBalance(), before);
    });
    await t.test(
      "settings CRUD, ownership, funded opening and category selection",
      async () => {
        const user = "settings";
        const options = { user };
        assert.equal(
          (await post("/api/users/profile", { user, body: { name: user } }))
            .status,
          201,
        );
        assert.deepEqual(
          (await get("/api/balances", options)).body.data.balances,
          [],
        );
        assert.equal(
          (await get("/api/categories", { user, unit: null })).status,
          409,
        );
        assert.equal(
          (
            await post("/api/balances", {
              user,
              body: { label: "Invalid", initialAmount: 1.5 },
            })
          ).status,
          400,
        );
        const cash = await post("/api/balances", {
          user,
          body: { label: "Cash", initialAmount: 1234 },
        });
        assert.equal(cash.status, 201);
        assert.equal(cash.body.data.balance.balance, 1234);
        const balanceId = cash.body.data.balance.id;
        const [initial] = (await get("/api/categories", options)).body.data
          .categories;
        assert.equal(initial.isInitialAmount, true);
        const [opening] = (await get("/api/transactions", options)).body
          .transactions;
        assert.equal(opening.categoryId, initial.id);
        assert.equal(opening.amount, 1234);
        assert.equal(opening.type, "income");
        assert.equal(
          (
            await patch("/api/categories/" + initial.id, {
              user,
              body: { label: "Opening funds" },
            })
          ).status,
          200,
        );
        const savings = await post("/api/balances", {
          user,
          body: { label: "Savings", initialAmount: 2500 },
        });
        assert.equal(savings.status, 201);
        assert.equal(
          (await get("/api/categories", options)).body.data.categories.length,
          1,
        );
        assert.ok(
          (await get("/api/transactions", options)).body.transactions.every(
            (row) => row.categoryId === initial.id,
          ),
        );
        const makeCategory = (key, label) =>
          post("/api/categories", { user, key, body: { label } });
        assert.equal((await makeCategory(undefined, "Food")).status, 400);
        const category = await makeCategory("food", "Food");
        assert.equal(category.status, 201);
        const categoryId = category.body.data.category.id;
        const replay = await makeCategory("food", "Food");
        assert.equal(replay.status, 200);
        assert.equal(replay.headers.get("idempotency-replay"), "true");
        assert.equal(replay.body.data.category.id, categoryId);
        assert.equal((await makeCategory("food", "Other")).status, 409);
        assert.equal((await makeCategory("new-food", "Food")).status, 409);
        const foreign = (await get("/api/categories", { user: "alice" })).body
          .data.categories[0].id;
        const spend = {
          balanceId,
          categoryId,
          amount: 100,
          type: "expense",
          date,
        };
        assert.equal(
          (
            await post("/api/transactions", {
              user,
              key: "foreign",
              body: { ...spend, categoryId: foreign },
            })
          ).status,
          404,
        );
        assert.equal(
          (
            await post("/api/transactions", {
              user,
              key: "ambiguous",
              body: { ...spend, category: "Food" },
            })
          ).status,
          400,
        );
        const made = await post("/api/transactions", {
          user,
          key: "spend",
          body: spend,
        });
        assert.equal(made.status, 201);
        assert.equal(made.body.transactionData.categoryId, categoryId);
        assert.equal(
          (
            await post("/api/transactions", {
              user,
              key: "spend",
              body: { ...spend, categoryId: initial.id },
            })
          ).status,
          409,
        );
        const id = made.body.transactionID;
        assert.equal(
          (
            await patch("/api/transactions/" + id, {
              user,
              body: { categoryId: foreign },
            })
          ).status,
          404,
        );
        assert.equal(
          (
            await patch("/api/transactions/" + id, {
              user,
              body: { categoryId: initial.id },
            })
          ).status,
          200,
        );
        assert.equal(
          (await del("/api/categories/" + categoryId, options)).status,
          204,
        );
        assert.equal(
          (
            await patch("/api/balances/" + balanceId, {
              user: "bob",
              body: { label: "Foreign" },
            })
          ).status,
          404,
        );
        assert.equal(
          (await del("/api/categories/" + initial.id, { user: "bob" })).status,
          404,
        );
        assert.equal(
          (
            await patch("/api/balances/" + balanceId, {
              user,
              body: { label: "Wallet" },
            })
          ).status,
          200,
        );
        assert.equal(
          (await del("/api/transactions/" + id, options)).status,
          200,
        );
        assert.equal(
          (await del("/api/balances/" + balanceId, options)).status,
          409,
        );
        assert.equal(
          (await del("/api/categories/" + initial.id, options)).status,
          409,
        );
        const empty = await post("/api/balances", {
          user,
          body: { label: "Empty" },
        });
        assert.equal(empty.status, 201);
        assert.equal(
          (await del("/api/balances/" + empty.body.data.balance.id, options))
            .status,
          204,
        );
      },
    );
    await t.test("safe database failure response", async () => {
      await database.execute(
        sql`alter table transactions rename to transactions_test_failure`,
      );
      try {
        const failure = await get("/api/transactions", { user: "alice" });
        assert.equal(failure.status, 500);
        assert.equal(failure.body.message, "Failed to fetch transactions");
      } finally {
        await database.execute(
          sql`alter table transactions_test_failure rename to transactions`,
        );
      }
    });
    await t.test("lab quota counts every admitted attempt and is independent of other routes and users", async () => {
      const user = "lab-limited";
      const options = { user };
      assert.equal((await post("/api/users/profile", { user, body: { name: user } })).status, 201);
      const first = await get("/api/labs/balance", options);
      assert.equal(first.status, 200);
      assert.equal(first.headers.get("ratelimit-limit"), "80");
      assert.equal(first.headers.get("ratelimit-remaining"), "79");
      assert.match(first.headers.get("ratelimit-policy"), /80;w=7200/);
      assert.equal((await createLab(user, "quota-replay")).status, 201);
      assert.equal((await createLab(user, "quota-replay")).status, 200);
      assert.equal((await createLab(user, "quota-replay", { amount: 101 })).status, 409);
      // 4 calls above + 76 admitted invalid requests = 80. The extra request
      // must be rejected even when the final batch is concurrent.
      const responses = await Promise.all(Array.from({ length: 77 }, () =>
        post("/api/labs/transactions", { user, body: {} })
      ));
      assert.equal(responses.filter((r) => r.status === 400).length, 76);
      assert.equal(responses.filter((r) => r.status === 429).length, 1);
      const rejected = await get("/api/labs/balance", options);
      assert.equal(rejected.status, 429);
      assert.equal(rejected.body.code, "LAB_RATE_LIMIT_EXCEEDED");
      assert.equal(rejected.headers.get("ratelimit-remaining"), "0");
      assert.equal(rejected.headers.get("x-vaultex-money-unit"), "paise");
      const retryAfter = Number(rejected.headers.get("retry-after"));
      assert.ok(retryAfter > 0 && retryAfter <= 7200);
      assert.equal((await del("/api/labs/transactions", options)).status, 429);
      assert.equal((await get("/api/users/check", options)).status, 200);
      assert.equal((await post("/api/users/profile", { user: "lab-other", body: { name: "Other" } })).status, 201);
      const other = await get("/api/labs/balance", { user: "lab-other" });
      assert.equal(other.status, 200);
      assert.equal(other.headers.get("ratelimit-remaining"), "79");
    });
    await t.test(
      "100 successful requests per isolated user; next returns 429",
      async () => {
        for (let i = 0; i < 100; i++)
          assert.equal(
            (await get("/api/users/check", { user: "limited" })).status,
            200,
            "request " + (i + 1),
          );
        const result = await get("/api/users/check", { user: "limited" });
        assert.equal(result.status, 429);
        assert.match(result.body.message, /Too many requests/);
        assert.equal(
          (await get("/api/users/check", { user: "bob" })).status,
          200,
        );
      },
    );
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await pg.close();
    mock.restoreAll();
  }
});
