/**
 * Bound readiness independently of the pool's connection timeout. Share an
 * outstanding attempt (including a timed-out acquisition) so multiple probes
 * cannot create an unbounded queue of database work.
 */
export function createDatabaseHealthCheck(pool, timeoutMs = 2000) {
  let current;
  return function checkDatabaseConnection() {
    if (current) return current;

    const deadline = Date.now() + timeoutMs;
    const timeoutError = new Error("Database health check timed out");
    let expired = false;
    let client;
    let resolveProbe;
    let rejectProbe;
    current = new Promise((resolve, reject) => {
      resolveProbe = resolve;
      rejectProbe = reject;
    });
    const result = current;
    const timeout = setTimeout(() => {
      expired = true;
      rejectProbe(timeoutError);
      // Discard a connection stuck waiting for a query reply. A pending pool
      // acquisition remains shared until pg's connectionTimeoutMillis expires.
      if (client) {
        const active = client;
        client = undefined;
        active.release(timeoutError);
      }
    }, timeoutMs);

    void (async () => {
      let failure;
      try {
        client = await pool.connect();
        if (expired) return;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw timeoutError;
        await client.query({ text: "SELECT 1", query_timeout: remaining });
        if (expired || Date.now() >= deadline) throw timeoutError;
        resolveProbe();
      } catch (error) {
        failure = error;
        rejectProbe(error);
      } finally {
        clearTimeout(timeout);
        // A late acquisition after the deadline did not run a query and can
        // be returned normally. A failed or timed-out query cannot.
        if (client) client.release(failure);
        current = undefined;
      }
    })();
    return result;
  };
}
