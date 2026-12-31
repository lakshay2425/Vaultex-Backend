import test from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  users,
  balances,
  transfers,
  categories,
  transactions,
  idempotencyKeys,
} from "../src/schema/postgres.js";

test("additive transfer migration retains existing user, balance and transaction rows", async () => {
  // Apply exactly the parent migration sequence, insert a real ledger fixture,
  // then apply the actual full migration folder without resetting any data.
  const parent = mkdtempSync(join(tmpdir(), "vaultex-transfer-parent-"));
  const engine = new PGlite();
  const database = drizzle(engine);
  try {
    const journal = JSON.parse(
      readFileSync("./drizzle/meta/_journal.json", "utf8"),
    );
    journal.entries = journal.entries.filter((entry) => entry.idx < 6);
    mkdirSync(join(parent, "meta"));
    writeFileSync(join(parent, "meta/_journal.json"), JSON.stringify(journal));
    for (const entry of journal.entries)
      cpSync(
        "./drizzle/" + entry.tag + ".sql",
        join(parent, entry.tag + ".sql"),
      );
    await migrate(database, { migrationsFolder: parent });
    await database
      .insert(users)
      .values({ id: "migration-owner", name: "Migration fixture" });
    const [balance] = await database
      .insert(balances)
      .values({
        userId: "migration-owner",
        key: "bank",
        label: "Bank",
        balance: 1234n,
      })
      .returning();
    const [category] = await database
      .insert(categories)
      .values({ userId: "migration-owner", key: "salary", label: "Salary" })
      .returning();
    const [key] = await database
      .insert(idempotencyKeys)
      .values({
        userId: "migration-owner",
        key: "seed",
        type: "transaction",
        hash: "a".repeat(64),
      })
      .returning();
    await database
      .insert(transactions)
      .values({
        userId: "migration-owner",
        balanceId: balance.id,
        categoryId: category.id,
        idempotencyKeyId: key.id,
        amount: 1234n,
        type: "income",
        date: new Date("2026-01-01"),
      });
    const snapshot = async () =>
      Promise.all(
        [users, balances, categories, idempotencyKeys, transactions].map(
          (table) => database.select().from(table),
        ),
      );
    const before = await snapshot();
    await migrate(database, { migrationsFolder: "./drizzle" });
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await database.select().from(transfers), []);
    // A second ordinary schema migration is a no-op, not a reset.
    await migrate(database, { migrationsFolder: "./drizzle" });
    assert.deepEqual(await snapshot(), before);
  } finally {
    await engine.close();
    rmSync(parent, { recursive: true, force: true });
  }
});
