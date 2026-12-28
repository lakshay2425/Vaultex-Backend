import { config } from "./src/config/config.js";
import { initializeApp } from "./app.js";
import { closeDatabase } from "./src/config/postgres.js";
import {
  createGracefulShutdown,
  shutdownTimeout,
} from "./src/utilis/gracefulShutdown.js";

const startServer = async () => {
  try {
    const app = await initializeApp();
    const PORT = config.get("PORT");
    const server = app.listen(PORT);
    const shutdown = createGracefulShutdown({
      server,
      markDraining: () => {
        app.locals.shuttingDown = true;
      },

      closeDatabase,
      timeoutMs: shutdownTimeout(process.env.SHUTDOWN_TIMEOUT_MS),
    });

    server.once("listening", () => {
      console.log(`Server is running on port ${server.address().port}`);
      process.on("SIGINT", () => { void shutdown("SIGINT"); });
      process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
    });
    server.once("error", (error) => {
      console.error("Failed to start server:", error.message);
      process.exit(1);
    });
  } catch (error) {
    console.error("Failed to start server:", error.message);
    process.exit(1);
  }
};

startServer();
