import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { v7 } from "uuid";

const postgresUrl = process.env.VAULTEX_TEST_POSTGRES_URL;
test(
  "real PostgreSQL settings HTTP routes and concurrent initial funding",
  { skip: !postgresUrl, timeout: 45000 },
  async () => {
    // Explicit disposable database only. No existing database is modified.
    const admin = new pg.Pool({ connectionString: postgresUrl });
    const name = "vaultex_settings_" + v7().replaceAll("-", "");
    let pool;
    let server;
    let closeDatabase;
    try {
      await admin.query(`CREATE DATABASE "${name}"`);
      const url = new URL(postgresUrl);
      url.pathname = "/" + name;
      pool = new pg.Pool({ connectionString: url.href });
      await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
      Object.assign(process.env, {
        NODE_ENV: "development",
        BYPASS_AUTH: "true",
        AUTH_URL: "http://127.0.0.1:8080",
        FRONTEND_URL: "http://127.0.0.1:5173",
        DATABASE_URL: url.href,
      });
      ({ closeDatabase } = await import("../src/config/postgres.js"));
      const { default: app } = await import("../app.js");
      server = app.listen(0, "127.0.0.1");
      await new Promise((resolve) => server.once("listening", resolve));
      const base = "http://127.0.0.1:" + server.address().port;
      const call = async (method, path, body, key) => {
        const response = await fetch(base + path, {
          method,
          headers: {
            "X-Vaultex-Money-Unit": "paise",
            ...(key ? { "X-Idempotency-Key": key } : {}),
            ...(body !== undefined
              ? { "Content-Type": "application/json" }
              : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return {
          status: response.status,
          marker: response.headers.get("X-Vaultex-Money-Unit"),
          body: response.status === 204 ? undefined : await response.json(),
        };
      };
      assert.equal((await call("GET", "/health")).body.moneyUnit, "paise");
      assert.equal(
        (await call("POST", "/api/users/profile", { name: "Fixture" })).status,
        201,
      );
      assert.deepEqual(
        (await call("GET", "/api/balances")).body.data.balances,
        [],
      );
      assert.equal((await call("GET", "/api/labs/balance")).status, 200);
      assert.equal(
        (
          await call("POST", "/api/balances", {
            label: "Invalid",
            initialAmount: 2.5,
          })
        ).status,
        400,
      );
      const results = await Promise.all(
        [
          ["Cash", 1000],
          ["Savings", 2000],
          ["Travel", 3000],
          ["Fourth", 4000],
        ].map(([label, initialAmount]) =>
          call("POST", "/api/balances", { label, initialAmount }),
        ),
      );
      assert.equal(results.filter((r) => r.status === 201).length, 3);
      assert.equal(results.filter((r) => r.status === 409).length, 1);
      const categories = await call("GET", "/api/categories");
      assert.equal(categories.marker, "paise");
      assert.equal(categories.body.data.categories.length, 1);
      const [initial] = categories.body.data.categories;
      const txns = (await call("GET", "/api/transactions")).body.transactions;
      assert.equal(txns.length, 3);
      assert.ok(txns.every((t) => t.categoryId === initial.id));
      assert.equal(
        (
          await call("PATCH", "/api/categories/" + initial.id, {
            label: "Opening funds",
          })
        ).status,
        200,
      );
      const balanceId = txns[0].balanceId;
      assert.equal(
        (
          await call("PATCH", "/api/balances/" + balanceId, {
            label: "Renamed balance",
          })
        ).status,
        200,
      );
      assert.equal(
        (await call("POST", "/api/categories", { label: "Food" })).status,
        400,
      );
      const created = await call(
        "POST",
        "/api/categories",
        { label: "Food" },
        "create-food",
      );
      assert.equal(created.status, 201);
      const categoryId = created.body.data.category.id;
      const replay = await call(
        "POST",
        "/api/categories",
        { label: "Food" },
        "create-food",
      );
      assert.equal(replay.status, 200);
      assert.equal(replay.body.data.category.id, categoryId);
      const data = {
        balanceId,
        categoryId,
        amount: 100,
        type: "expense",
        date: new Date().toISOString(),
      };
      const made = await call("POST", "/api/transactions", data, "spend");
      assert.equal(made.status, 201);
      const id = made.body.transactionID;
      assert.equal(
        (
          await call("PATCH", "/api/transactions/" + id, {
            categoryId: initial.id,
          })
        ).status,
        200,
      );
      assert.equal(
        (await call("DELETE", "/api/categories/" + categoryId)).status,
        204,
      );
      assert.equal(
        (await call("DELETE", "/api/transactions/" + id)).status,
        200,
      );
      assert.equal(
        (await call("DELETE", "/api/balances/" + balanceId)).status,
        409,
      );
      assert.equal(
        (await call("DELETE", "/api/categories/" + initial.id)).status,
        409,
      );
      assert.equal(
        (await call("PATCH", "/api/categories/" + v7(), { label: "Unknown" }))
          .status,
        404,
      );
      assert.equal((await call("DELETE", "/api/balances/" + v7())).status, 404);

      // Race delete against a transaction on an otherwise-unused category.
      const unused = (
        await call("POST", "/api/categories", { label: "Race" }, "new-race")
      ).body.data.category.id;
      const [entry, removed] = await Promise.all([
        call(
          "POST",
          "/api/transactions",
          { ...data, categoryId: unused, amount: 1 },
          "category-race",
        ),
        call("DELETE", "/api/categories/" + unused),
      ]);
      assert.ok(
        (entry.status === 201 && removed.status === 409) ||
          (entry.status === 404 && removed.status === 204),
      );
    } finally {
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      if (closeDatabase) await closeDatabase();
      if (pool) await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
      await admin.end();
    }
  },
);
