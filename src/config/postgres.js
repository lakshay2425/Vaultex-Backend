import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../schema/postgres.js";
import { createDatabaseHealthCheck } from "./database-health.js";

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 5000,
});

pool.on("error", (e) => console.error("PostgreSQL pool error:", e.message));

export const db = drizzle(pool, { schema });

export const checkDatabaseConnection = createDatabaseHealthCheck(pool);

export async function connectToDatabase() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  await pool.query("SELECT 1");
}

export const closeDatabase = () => pool.end();
