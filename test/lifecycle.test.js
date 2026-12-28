import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createDatabaseHealthCheck } from "../src/config/database-health.js";
import { createGracefulShutdown, shutdownTimeout } from "../src/utilis/gracefulShutdown.js";

const silent = { info() {}, error() {} };

test("DB readiness executes SELECT 1 and discards failed connections", async () => {
  const calls = [], releases = [];
  let queryError;
  const pool = {
    async connect() {
      return {
        async query(options) {
          calls.push(options);
          if (queryError) throw queryError;
        },
        release(error) { releases.push(error); },
      };
    },
  };
  const check = createDatabaseHealthCheck(pool, 100);
  await check();
  assert.equal(calls[0].text, "SELECT 1");
  assert.ok(calls[0].query_timeout > 0 && calls[0].query_timeout <= 100);
  assert.deepEqual(releases, [undefined]);
  queryError = new Error("database failed");
  await assert.rejects(check(), /database failed/);
  assert.equal(releases[1], queryError);
  queryError = undefined;
  await check();
  assert.equal(calls.length, 3, "later health checks can recover");
});

test("DB readiness bounds exhausted pool wait and shares late acquisitions", async () => {
  let complete, connects = 0, queries = 0, releases = 0;
  const pool = {
    connect() {
      connects++;
      return new Promise((resolve) => { complete = resolve; });
    },
  };
  const check = createDatabaseHealthCheck(pool, 30);
  const inFlight = check();
  assert.equal(inFlight, check());
  await assert.rejects(inFlight, /timed out/);
  await assert.rejects(check(), /timed out/);
  assert.equal(connects, 1);
  complete({ async query() { queries++; }, release() { releases++; } });
  await delay(0);
  assert.equal(queries, 0, "a late acquisition must not start a query");
  assert.equal(releases, 1);
});

test("DB readiness releases a stuck active query on its deadline", async () => {
  let rejectQuery, releases = 0;
  const pool = {
    async connect() {
      return {
        query() { return new Promise((_, reject) => { rejectQuery = reject; }); },
        release(error) {
          releases++;
          assert.match(error.message, /timed out/);
          rejectQuery(error);
        },
      };
    },
  };
  const check = createDatabaseHealthCheck(pool, 30);
  await assert.rejects(check(), /timed out/);
  await delay(0);
  assert.equal(releases, 1, "timed-out client is discarded exactly once");
});

test("shutdown drains active HTTP response before closing the DB, once per process", { timeout: 5000 }, async () => {
  const events = [];
  let allowFinish, admitted;
  const started = new Promise((resolve) => { admitted = resolve; });
  const release = new Promise((resolve) => { allowFinish = resolve; });
  const server = createServer(async (_req, res) => {
    admitted();
    await release;
    events.push("response");
    res.end("finished");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const exitCodes = [];
  const stop = createGracefulShutdown({
    server,
    markDraining: () => events.push("draining"),
    closeDatabase: async () => events.push("database"),
    timeoutMs: 2000,
    exit: (code) => exitCodes.push(code),
    logger: silent,
  });
  try {
    const active = fetch(url);
    await started;
    const stopping = stop("SIGTERM");
    assert.equal(stopping, stop("SIGINT"));
    assert.equal(server.listening, false);
    assert.deepEqual(events, ["draining"]);
    await assert.rejects(fetch(url, { signal: AbortSignal.timeout(500) }));
    allowFinish();
    assert.equal(await (await active).text(), "finished");
    assert.equal(await stopping, 0);
    assert.deepEqual(events, ["draining", "response", "database"]);
    assert.deepEqual(exitCodes, [0]);
  } finally {
    allowFinish();
    server.closeAllConnections();
    if (server.listening) server.close();
  }
});

test("shutdown bounds both a hung HTTP request and a hung database close", { timeout: 5000 }, async () => {
  let admitted;
  const started = new Promise((resolve) => { admitted = resolve; });
  const server = createServer(() => admitted());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const codes = [];
  let closed = 0;
  const stop = createGracefulShutdown({
    server,
    markDraining() {},
    closeDatabase: () => { closed++; return new Promise(() => {}); },
    timeoutMs: 150,
    exit: (code) => codes.push(code),
    logger: silent,
  });
  const pending = fetch(url).catch((error) => error);
  await started;
  assert.equal(await stop("SIGINT"), 1);
  assert.equal(closed, 1);
  assert.deepEqual(codes, [1]);
  assert.ok(await pending instanceof Error);
  assert.equal(shutdownTimeout("invalid"), 10000);
  assert.equal(shutdownTimeout("10000"), 10000);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  test(`server.js handles ${signal} and closes the pool before clean exit`, { timeout: 10000 }, async () => {
    // Use the actual server entrypoint with an isolated DB boundary. No
    // database connection or authentication service is accessed.
    const child = spawn(process.execPath, [
      "--experimental-test-module-mocks",
      "--input-type=module",
      "-e",
      `
        import { mock } from "node:test";
        mock.module(new URL("./src/config/postgres.js", import.meta.url).href, {
          namedExports: {
            db: {},
            connectToDatabase: async () => {},
            checkDatabaseConnection: async () => {},
            closeDatabase: async () => { console.log("TEST_POOL_CLOSED"); },
          }
        });
        await import("./server.js");
      `,
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: "0",
        NODE_ENV: "development",
        BYPASS_AUTH: "false",
        AUTH_URL: "http://127.0.0.1:3001",
        FRONTEND_URL: "http://127.0.0.1:5173",
        DATABASE_URL: "postgresql://unused:unused@127.0.0.1:1/vaultex_test",
        SHUTDOWN_TIMEOUT_MS: "2000",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "", errors = "";
    child.stderr.setEncoding("utf8").on("data", (part) => { errors += part; });
    const exited = once(child, "exit");
    try {
      const port = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Server did not start: " + errors)), 5000);
        child.stdout.setEncoding("utf8").on("data", (part) => {
          output += part;
          const match = output.match(/Server is running on port (\d+)/);
          if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
        });
        void exited.then(([code]) => {
          clearTimeout(timeout);
          reject(new Error(`Premature exit ${code}: ${errors}`));
        });
      });
      const health = await fetch("http://127.0.0.1:" + port + "/health");
      assert.equal(health.status, 200);
      assert.equal((await health.json()).moneyUnit, "paise");
      child.kill(signal);
      const [code, exitSignal] = await exited;
      assert.equal(exitSignal, null);
      assert.equal(code, 0, errors);
      assert.match(output, /HTTP requests drained[\s\S]*TEST_POOL_CLOSED[\s\S]*Graceful shutdown complete/);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    }
  });
}
