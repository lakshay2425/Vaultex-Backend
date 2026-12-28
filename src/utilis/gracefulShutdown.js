const DEFAULT_TIMEOUT_MS = 10_000;

export function shutdownTimeout(value) {
  const milliseconds = Number(value);
  return Number.isSafeInteger(milliseconds) &&
    milliseconds >= 100 &&
    milliseconds <= 2_147_483_647
    ? milliseconds
    : DEFAULT_TIMEOUT_MS;
}

function closeHttpServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

/**
 * Stop acceptance immediately, drain existing work, and close PostgreSQL.
 * Reserve a small part of the total deadline for forced cleanup. A second
 * signal cannot start another shutdown or close the pool twice.
 */
export function createGracefulShutdown({
  server,
  markDraining,
  closeDatabase,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  exit = (code) => process.exit(code),
  logger = console,
}) {
  let shutdownPromise;
  let draining = false;
  let databasePromise;
  const totalTimeout = shutdownTimeout(timeoutMs);
  const cleanupReserve = Math.min(1000, Math.floor(totalTimeout / 5));
  const closePool = () => {
    databasePromise ??= Promise.resolve().then(closeDatabase);
    return databasePromise;
  };

  // A connection that was busy when server.close() ran can become idle
  // later. Close it after the final response has flushed, instead of
  // waiting out its keep-alive timeout.
  server.on("request", (_req, res) => {
    res.once("finish", () => {
      if (draining) setImmediate(() => server.closeIdleConnections());
    });
  });

  async function drainAndClose(signal) {
    logger.info(`Graceful shutdown started (${signal})`);
    draining = true;
    markDraining();

    let drainTimer;
    let deadlineTimer;
    const deadline = new Promise((resolve) => {
      deadlineTimer = setTimeout(() => resolve(1), totalTimeout);
    });
    const cleanup = (async () => {
      let exitCode = 0;
      try {
        const drainDeadline = new Promise((_, reject) => {
          drainTimer = setTimeout(
            () => reject(new Error("HTTP drain deadline exceeded")),
            totalTimeout - cleanupReserve,
          );
        });
        await Promise.race([closeHttpServer(server), drainDeadline]);
        logger.info("HTTP requests drained");
      } catch (error) {
        exitCode = 1;
        logger.error("HTTP shutdown incomplete:", error.message);
        server.closeAllConnections();
      } finally {
        clearTimeout(drainTimer);
      }

      try {
        await closePool();
        logger.info("PostgreSQL connection pool closed");
      } catch (error) {
        exitCode = 1;
        logger.error("PostgreSQL pool close failed:", error.message);
      }
      return exitCode;
    })();

    const code = await Promise.race([cleanup, deadline]);
    clearTimeout(deadlineTimer);
    clearTimeout(drainTimer);
    if (code !== 0) {
      // The total deadline also bounds a hung pool close.
      server.closeAllConnections();
      void closePool().catch(() => {});
      logger.error("Graceful shutdown incomplete; exiting with status 1");
    } else {
      logger.info("Graceful shutdown complete");
    }
    exit(code);
    return code;
  }

  return function shutdown(signal) {
    shutdownPromise ??= drainAndClose(signal);
    return shutdownPromise;
  };
}
