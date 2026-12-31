import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { and, eq, sql } from "drizzle-orm";
import { v7, version } from "uuid";
import {
  balances,
  transfers,
  users,
  idempotencyKeys,
  labBalances,
} from "../src/schema/postgres.js";

const postgresUrl = process.env.VAULTEX_TEST_POSTGRES_URL;

test(
  "immutable transfers and reversals through the actual HTTP app",
  { timeout: 60000 },
  async (t) => {
    let admin, pool, dbName, engine, server;
    const owner = "transfer-owner";
    const other = "transfer-other";
    const racer = "transfer-racer";
    let database;
    try {
      if (postgresUrl) {
        admin = new pg.Pool({ connectionString: postgresUrl });
        dbName = "vaultex_test_" + v7().replaceAll("-", "");
        await admin.query(`CREATE DATABASE "${dbName}"`);
        const url = new URL(postgresUrl);
        url.pathname = "/" + dbName;
        pool = new pg.Pool({
          connectionString: url.href,
          options: "-c statement_timeout=10000",
          application_name: dbName,
          max: 12,
        });
        database = drizzlePg(pool);
        await migratePg(database, { migrationsFolder: "./drizzle" });
      } else {
        engine = new PGlite();
        database = drizzle(engine);
        await migrate(database, { migrationsFolder: "./drizzle" });
      }

      Object.assign(process.env, {
        NODE_ENV: "development",
        BYPASS_AUTH: "false",
        AUTH_URL: "http://127.0.0.1:3001",
        FRONTEND_URL: "http://127.0.0.1:5173",
        DATABASE_URL: "postgresql://unused:unused@127.0.0.1:1/vaultex_test",
      });
      mock.module(new URL("../src/config/postgres.js", import.meta.url).href, {
        namedExports: {
          db: database,
          connectToDatabase: async () => {},
          checkDatabaseConnection: async () => {},
          closeDatabase: async () => {},
        },
      });
      mock.module(new URL("../src/utilis/jwt.js", import.meta.url).href, {
        namedExports: {
          verifyToken: async (token) => ({
            sub: [owner, other, racer].includes(token) ? token : undefined,
          }),
        },
      });
      const { default: app } = await import("../app.js");
      server = app.listen(0, "127.0.0.1");
      await new Promise((resolve) => server.once("listening", resolve));
      const origin = "http://127.0.0.1:" + server.address().port;
      const request = async (
        method,
        path,
        { user = owner, unit = "paise", key, body } = {},
      ) => {
        const response = await fetch(origin + path, {
          method,
          headers: {
            ...(user ? { cookie: "token=" + user } : {}),
            ...(unit ? { "X-Vaultex-Money-Unit": unit } : {}),
            ...(key ? { "X-Idempotency-Key": key } : {}),
            ...(body !== undefined
              ? { "Content-Type": "application/json" }
              : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return {
          status: response.status,
          body:
            response.status === 204
              ? null
              : response.headers
                    .get("content-type")
                    ?.includes("application/json")
                ? await response.json()
                : await response.text(),
          headers: response.headers,
        };
      };
      const post = (body, key = v7(), user = owner, extra = {}) =>
        request("POST", "/api/transfers", { user, key, body, ...extra });
      const reverse = (id, key = v7(), user = owner, body = {}) =>
        request("POST", "/api/transfers/" + id + "/reverse", {
          user,
          key,
          body,
        });
      const list = (query = "", user = owner) =>
        request("GET", "/api/transfers" + (query ? "?" + query : ""), { user });
      const del = (id, user = owner) =>
        request("DELETE", "/api/balances/" + id, { user });
      const createBalance = async (label, amount, user = owner) => {
        const result = await request("POST", "/api/balances", {
          user,
          body: { label, initialAmount: amount },
        });
        assert.equal(result.status, 201, JSON.stringify(result.body));
        return result.body.data.balance.id;
      };
      const amount = async (id) => {
        const [row] = await database
          .select()
          .from(balances)
          .where(eq(balances.id, id));
        return row?.balance;
      };
      const keyCount = async (key, user = owner) =>
        (
          await database
            .select()
            .from(idempotencyKeys)
            .where(
              and(
                eq(idempotencyKeys.userId, user),
                eq(idempotencyKeys.type, "transfer"),
                eq(idempotencyKeys.key, key),
              ),
            )
        ).length;
      const count = async (user = owner) =>
        (
          await database
            .select()
            .from(transfers)
            .where(eq(transfers.userId, user))
        ).length;
      const analytics = async (user = owner) =>
        (await request("GET", "/api/analytics", { user })).body;
      const transferBody = (sourceBalanceId, destinationBalanceId, amount) => ({
        sourceBalanceId,
        destinationBalanceId,
        amount,
      });
      await database.insert(users).values([
        { id: owner, name: "Owner", plan: "paid" },
        { id: other, name: "Other", plan: "paid" },
        { id: racer, name: "Racer", plan: "paid" },
      ]);
      await database.insert(labBalances).values({ userId: owner });
      const a = await createBalance("Bank", 10000);
      const b = await createBalance("Cash", 0);
      const c = await createBalance("Wallet", 10000);
      const d = await createBalance("Savings", 0);
      const foreign = await createBalance("Private", 900, other);
      const foreign2 = await createBalance("Private cash", 0, other);
      const initialAnalytics = await analytics();
      const initialMoney = await Promise.all([a, b, c, d].map(amount));

      let original, intermediate, reversal;
      await t.test(
        "auth, validation, ownership and exact paise movement",
        async () => {
          const input = transferBody(a, b, 10000);
          assert.equal((await post(input, "unauth", null)).status, 400);
          assert.equal((await post(input, "bad-token", "invalid")).status, 401);
          assert.equal(
            (await post(input, "missing-marker", owner, { unit: null })).body
              .code,
            "MONEY_UNIT_UPDATE_REQUIRED",
          );
          assert.equal((await post(input, null)).status, 400);
          for (const body of [
            transferBody(a, a, 1),
            transferBody(a, a.toUpperCase(), 1),
            transferBody(a, b, 0),
            transferBody(a, b, -1),
            transferBody(a, b, 1.5),
            transferBody(a, b, "1"),
            transferBody(a, b, 100000000001),
            transferBody("bad", b, 1),
            transferBody(owner, b, 1),
            { ...input, userId: other },
            { ...input, reversalOfTransferId: v7() },
          ])
            assert.equal((await post(body)).status, 400, JSON.stringify(body));
          for (const body of [
            transferBody(a, foreign, 1),
            transferBody(foreign, b, 1),
            transferBody(v7(), b, 1),
          ]) {
            const key = v7();
            assert.equal((await post(body, key)).status, 404);
            assert.equal(await keyCount(key), 0);
          }
          assert.equal(
            (await post(transferBody(b, c, 1), "not-funded")).body.code,
            "INSUFFICIENT_BALANCE",
          );
          assert.equal(await keyCount("not-funded"), 0);
          assert.equal(await count(), 0);
          assert.deepEqual(
            await Promise.all([a, b, c, d].map(amount)),
            initialMoney,
          );
          const result = await post(input, "original");
          assert.equal(result.status, 201, JSON.stringify(result.body));
          original = result.body.transfer;
          assert.equal(version(original._id), 7);
          assert.equal(original.sourceBalance, "Bank");
          assert.equal(original.destinationBalance, "Cash");
          assert.equal(original.amount, 10000);
          assert.equal(original.reversalOfTransferId, null);
          assert.equal(original.reversedByTransferId, null);
          assert.equal(await amount(a), 0n);
          assert.equal(await amount(b), 10000n);
          const replay = await post(
            { ...input, sourceBalanceId: a.toUpperCase() },
            "original",
          );
          assert.equal(replay.status, 200);
          assert.equal(replay.headers.get("Idempotency-Replay"), "true");
          assert.equal(replay.body.transfer._id, original._id);
          assert.equal(
            (await post(transferBody(c, d, 1), "original")).body.code,
            "IDEMPOTENCY_PAYLOAD_MISMATCH",
          );
          assert.equal(await count(), 1);
          assert.equal((await del(b)).body.code, "BALANCE_HAS_TRANSFERS");
          assert.equal((await del(a)).body.code, "BALANCE_HAS_TRANSFERS");
          assert.equal(await amount(foreign), 900n);
          const separate = await post(
            transferBody(foreign, foreign2, 100),
            "original",
            other,
          );
          assert.equal(separate.status, 201);
          assert.equal(await count(other), 1);
          assert.deepEqual(await analytics(), initialAnalytics);
        },
      );

      await t.test(
        "reversal derives funds and accounts, replays safely and stays immutable",
        async () => {
          assert.equal(
            (await reverse(original._id, "original")).body.code,
            "IDEMPOTENCY_PAYLOAD_MISMATCH",
          );
          assert.equal(
            (await reverse(original._id, "foreign", other)).status,
            404,
          );
          assert.equal(await keyCount("foreign", other), 0);
          assert.equal((await reverse(v7(), "missing")).status, 404);
          assert.equal((await reverse("bad", "bad")).status, 400);
          assert.equal((await reverse(original._id, null)).status, 400);
          assert.equal(
            (await reverse(original._id, "override", owner, { amount: 1 }))
              .status,
            400,
          );
          const result = await post(transferBody(b, c, 9000), "spend");
          assert.equal(result.status, 201);
          intermediate = result.body.transfer;
          const blocked = await reverse(original._id, "reverse-original");
          assert.equal(blocked.body.code, "INSUFFICIENT_BALANCE");
          assert.equal(await keyCount("reverse-original"), 0);
          assert.equal(await amount(a), 0n);
          assert.equal(await amount(b), 1000n);
          assert.equal(
            (await reverse(intermediate._id, "restore")).status,
            201,
          );
          const before = (
            await database
              .select()
              .from(transfers)
              .where(eq(transfers.id, original._id))
          )[0];
          const done = await reverse(original._id, "reverse-original");
          assert.equal(done.status, 201, JSON.stringify(done.body));
          reversal = done.body.transfer;
          assert.equal(reversal.sourceBalanceId, b);
          assert.equal(reversal.destinationBalanceId, a);
          assert.equal(reversal.amount, original.amount);
          assert.equal(reversal.reversalOfTransferId, original._id);
          assert.equal(reversal.reversedByTransferId, null);
          assert.deepEqual(
            (
              await database
                .select()
                .from(transfers)
                .where(eq(transfers.id, original._id))
            )[0],
            before,
          );
          assert.equal(await amount(a), 10000n);
          assert.equal(await amount(b), 0n);
          const replay = await reverse(original._id, "reverse-original");
          assert.equal(replay.status, 200);
          assert.equal(replay.headers.get("Idempotency-Replay"), "true");
          assert.equal(replay.body.transfer._id, reversal._id);
          assert.equal(
            (await reverse(original._id, "reverse-again")).body.code,
            "TRANSFER_ALREADY_REVERSED",
          );
          assert.equal(await keyCount("reverse-again"), 0);
          assert.equal(
            (await reverse(reversal._id)).body.code,
            "TRANSFER_IS_REVERSAL",
          );
          assert.equal(
            (await reverse(intermediate._id, "reverse-original")).body.code,
            "IDEMPOTENCY_PAYLOAD_MISMATCH",
          );
          assert.equal(
            (
              await request("PATCH", "/api/transfers/" + original._id, {
                body: { amount: 1 },
              })
            ).status,
            404,
          );
          assert.equal(
            (await request("DELETE", "/api/transfers/" + original._id)).status,
            404,
          );
          assert.deepEqual(
            await Promise.all([a, b, c, d].map(amount)),
            initialMoney,
          );
          const history = await list();
          assert.equal(
            history.body.transfers.find((row) => row._id === original._id)
              .reversedByTransferId,
            reversal._id,
          );
          assert.equal(
            history.body.transfers.find((row) => row._id === reversal._id)
              .reversalOfTransferId,
            original._id,
          );
          assert.equal((await del(b)).body.code, "BALANCE_HAS_TRANSFERS");
        },
      );

      await t.test(
        "database ownership and unique reversal constraints reject invalid direct inserts",
        async () => {
          const invalid = async (overrides, code) => {
            await assert.rejects(
              database.transaction(async (tx) => {
                const [key] = await tx
                  .insert(idempotencyKeys)
                  .values({
                    userId: owner,
                    type: "transfer",
                    key: v7(),
                    hash: "c".repeat(64),
                  })
                  .returning();
                return tx.insert(transfers).values({
                  userId: owner,
                  sourceBalanceId: a,
                  destinationBalanceId: b,
                  amount: 1n,
                  idempotencyKeyId: key.id,
                  ...overrides,
                });
              }),
              (error) => error.code === code || error.cause?.code === code,
            );
          };
          await invalid({ destinationBalanceId: foreign }, "23503");
          await invalid({ sourceBalanceId: foreign }, "23503");
          await invalid({ sourceBalanceId: b }, "23514");
          await invalid({ amount: 0n }, "23514");
          const [foreignOriginal] = await database
            .select()
            .from(transfers)
            .where(eq(transfers.userId, other));
          await invalid({ reversalOfTransferId: foreignOriginal.id }, "23503");
          await invalid(
            {
              sourceBalanceId: b,
              destinationBalanceId: a,
              amount: 10000n,
              reversalOfTransferId: original._id,
            },
            "23505",
          );
        },
      );

      await t.test(
        "late SQL failure rolls back both balance changes and request key",
        async () => {
          await database.execute(
            sql.raw(
              "CREATE FUNCTION transfer_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test rollback after balance updates'; END $$",
            ),
          );
          await database.execute(
            sql.raw(
              "CREATE TRIGGER transfer_test_fail BEFORE INSERT ON transfers FOR EACH ROW EXECUTE FUNCTION transfer_test_fail()",
            ),
          );
          try {
            const before = await Promise.all([a, b].map(amount));
            const beforeCount = await count();
            assert.equal(
              (await post(transferBody(a, b, 17), "rollback")).status,
              500,
            );
            assert.deepEqual(await Promise.all([a, b].map(amount)), before);
            assert.equal(await count(), beforeCount);
            assert.equal(await keyCount("rollback"), 0);
          } finally {
            await database.execute(
              sql.raw("DROP TRIGGER transfer_test_fail ON transfers"),
            );
            await database.execute(
              sql.raw("DROP FUNCTION transfer_test_fail()"),
            );
          }
          assert.equal(
            (await post(transferBody(a, b, 17), "rollback")).status,
            201,
          );
          assert.equal(await amount(a), 9983n);
          assert.equal(await amount(b), 17n);
        },
      );

      await t.test(
        "stable history pagination, both-direction filtering and no other user/analytics leaks",
        async () => {
          for (let i = 0; i < 25; i++)
            assert.equal(
              (
                await post(
                  i % 2 ? transferBody(b, a, 1) : transferBody(a, b, 1),
                )
              ).status,
              201,
            );
          // Create exact microsecond ties at the page boundary for the cursor test.
          const rows = await database
            .select()
            .from(transfers)
            .where(eq(transfers.userId, owner));
          for (let i = 0; i < rows.length; i++)
            await database
              .update(transfers)
              .set({
                createdAt: sql`('2026-12-31T00:00:00.123456Z'::timestamptz + (${i % 2} * interval '1 microsecond'))`,
              })
              .where(eq(transfers.id, rows[i].id));
          const first = await list();
          assert.equal(first.status, 200, JSON.stringify(first.body));
          assert.equal(first.headers.get("cache-control"), "no-store");
          assert.equal(first.body.transfers.length, 20);
          assert.equal(first.body.hasMore, true);
          const next = await list(
            "cursor=" + encodeURIComponent(first.body.nextCursor),
          );
          assert.equal(next.status, 200);
          assert.equal(next.body.hasMore, false);
          assert.equal(next.body.nextCursor, null);
          const ids = [...first.body.transfers, ...next.body.transfers].map(
            (row) => row._id,
          );
          assert.equal(ids.length, await count());
          assert.equal(new Set(ids).size, ids.length);
          assert.equal(
            (await list("cursor=" + first.body.nextCursor, other)).status,
            400,
          );
          assert.equal(
            (await list("balanceId=" + a + "&cursor=" + first.body.nextCursor))
              .status,
            400,
          );
          assert.equal((await list("cursor=not-a-cursor")).status, 400);
          assert.equal((await list("balanceId=" + foreign)).status, 404);
          assert.equal((await list("balanceId=" + d)).body.transfers.length, 0);
          const bPage = await list("balanceId=" + b);
          assert.ok(
            bPage.body.transfers.every(
              (row) =>
                row.sourceBalanceId === b || row.destinationBalanceId === b,
            ),
          );
          assert.equal((await list("", other)).body.transfers.length, 1);
          assert.deepEqual(await analytics(), initialAnalytics);
          assert.equal(
            (await Promise.all([a, b, c, d].map(amount))).reduce(
              (x, y) => x + y,
              0n,
            ),
            20000n,
          );
          const [lab] = await database
            .select()
            .from(labBalances)
            .where(eq(labBalances.userId, owner));
          assert.equal(lab.balance, 1000000n);
        },
      );

      await t.test(
        "native PostgreSQL: opposite transfers, overdraw, disjoint-key and distinct reversal races",
        { skip: !postgresUrl },
        async () => {
          const ra = await createBalance("A", 1000, racer),
            rb = await createBalance("B", 1000, racer);
          const rc = await createBalance("C", 1000, racer),
            rd = await createBalance("D", 1000, racer);
          const rpost = (body, key = v7()) => post(body, key, racer);
          const opposite = await Promise.all([
            rpost(transferBody(ra, rb, 100)),
            rpost(transferBody(rb, ra, 100)),
          ]);
          assert.deepEqual(
            opposite.map((result) => result.status),
            [201, 201],
          );
          assert.equal(await amount(ra), 1000n);
          assert.equal(await amount(rb), 1000n);
          const overdraw = await Promise.all([
            rpost(transferBody(ra, rb, 700)),
            rpost(transferBody(ra, rc, 700)),
          ]);
          assert.deepEqual(
            overdraw.map((result) => result.status).sort(),
            [201, 409],
          );
          assert.equal(
            overdraw.find((result) => result.status === 409).body.code,
            "INSUFFICIENT_BALANCE",
          );
          assert.equal(await amount(ra), 300n);
          const sameKey = await Promise.all([
            rpost(transferBody(rb, ra, 10), "same"),
            rpost(transferBody(rc, rd, 10), "same"),
          ]);
          assert.deepEqual(
            sameKey.map((result) => result.status).sort(),
            [201, 409],
          );
          assert.equal(
            sameKey.find((result) => result.status === 409).body.code,
            "IDEMPOTENCY_PAYLOAD_MISMATCH",
          );
          const duplicates = await Promise.all(
            Array.from({ length: 4 }, () =>
              rpost(transferBody(rc, rd, 10), "duplicate"),
            ),
          );
          assert.deepEqual(
            duplicates.map((result) => result.status).sort(),
            [200, 200, 200, 201],
          );
          const target = duplicates[0].body.transfer;
          assert.equal(
            new Set(duplicates.map((result) => result.body.transfer._id)).size,
            1,
          );
          const reverses = await Promise.all([
            reverse(target._id, "reversal-a", racer),
            reverse(target._id, "reversal-b", racer),
          ]);
          assert.deepEqual(
            reverses.map((result) => result.status).sort(),
            [201, 409],
          );
          assert.equal(
            reverses.find((result) => result.status === 409).body.code,
            "TRANSFER_ALREADY_REVERSED",
          );
          const winner = reverses.findIndex((result) => result.status === 201);
          assert.equal(
            (
              await reverse(
                target._id,
                winner === 0 ? "reversal-a" : "reversal-b",
                racer,
              )
            ).status,
            200,
          );
          assert.equal(
            await keyCount(winner === 0 ? "reversal-b" : "reversal-a", racer),
            0,
          );
          const target2 = (await rpost(transferBody(rd, rc, 5))).body.transfer;
          const revDupe = await Promise.all([
            reverse(target2._id, "same-reversal", racer),
            reverse(target2._id, "same-reversal", racer),
          ]);
          assert.deepEqual(
            revDupe.map((result) => result.status).sort(),
            [200, 201],
          );
          assert.equal(
            revDupe[0].body.transfer._id,
            revDupe[1].body.transfer._id,
          );
          assert.equal(
            (await Promise.all([ra, rb, rc, rd].map(amount))).reduce(
              (x, y) => x + y,
              0n,
            ),
            4000n,
          );
        },
      );

      await t.test(
        "native PostgreSQL: transfer versus deletion in both orders",
        { skip: !postgresUrl },
        async () => {
          // Destination generated first so its UUID sorts before source. Holding
          // its lock lets us deterministically queue both contender requests.
          const waitForLocks = async (n) => {
            for (let i = 0; i < 100; i++) {
              const { rows } = await admin.query(
                "SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'",
                [dbName],
              );
              if (rows.length >= n) return;
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            assert.fail(
              "Both requests should wait on actual PostgreSQL row locks",
            );
          };
          for (const transferFirst of [false, true]) {
            const dest = await createBalance(
              "Delete destination " + transferFirst,
              0,
              racer,
            );
            const src = await createBalance(
              "Delete source " + transferFirst,
              100,
              racer,
            );
            assert.ok(dest < src);
            const blocker = await pool.connect();
            let first, second;
            const key = "deletion-race-" + transferFirst;
            try {
              await blocker.query("BEGIN");
              await blocker.query(
                "SELECT id FROM balances WHERE id=$1 FOR UPDATE",
                [dest],
              );
              const move = () => post(transferBody(src, dest, 50), key, racer);
              const remove = () => del(dest, racer);
              first = transferFirst ? move() : remove();
              await waitForLocks(1);
              second = transferFirst ? remove() : move();
              await waitForLocks(2);
              await blocker.query("COMMIT");
            } finally {
              await blocker.query("ROLLBACK");
              blocker.release();
            }
            const [one, two] = await Promise.all([first, second]);
            if (transferFirst) {
              assert.equal(one.status, 201, JSON.stringify(one.body));
              assert.equal(two.body.code, "BALANCE_HAS_TRANSFERS");
              assert.equal(await amount(src), 50n);
              assert.equal(await amount(dest), 50n);
              await assert.rejects(
                database.delete(balances).where(eq(balances.id, dest)),
              );
            } else {
              assert.equal(one.status, 204);
              assert.equal(two.status, 404);
              assert.equal(await amount(src), 100n);
              assert.equal(await amount(dest), undefined);
              assert.equal(await keyCount(key, racer), 0);
            }
          }
        },
      );
    } finally {
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      if (engine) await engine.close();
      if (pool) await pool.end();
      if (admin) {
        if (dbName) await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
        await admin.end();
      }
    }
  },
);
