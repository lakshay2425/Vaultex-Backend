import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createUserRepository } from "../src/repositories/user.js";
import { createBalanceRepository } from "../src/repositories/balance.js";
import { createCategoryRepository } from "../src/repositories/category.js";
import { createTransactionRepository } from "../src/repositories/transaction.js";
import { dbOperation } from "../src/utilis/advanceFunctions.js";
import {
  balances,
  categories,
  transactions,
  labBalances,
  idempotencyKeys,
} from "../src/schema/postgres.js";
import { eq } from "drizzle-orm";

test("settings preserve identity, reuse initial category, enforce ownership and historical references", async () => {
  const engine = new PGlite();
  const database = drizzle(engine);
  try {
    await migrate(database, { migrationsFolder: "./drizzle" });
    const deps = { database, runDbOperation: dbOperation };
    const users = createUserRepository(deps);
    const balanceRepo = createBalanceRepository(deps);
    const categoryRepo = createCategoryRepository(deps);
    const txn = createTransactionRepository(deps);
    await users.create({ _id: "owner", name: "Owner", plan: "free" });
    await users.create({ _id: "other", name: "Other" });
    assert.deepEqual(await balanceRepo.findForUser("owner"), []);
    assert.equal((await database.select().from(labBalances)).length, 2);
    const first = (
      await balanceRepo.createForUser({
        userId: "owner",
        label: "Cash",
        initialAmount: 12345,
      })
    ).balance;
    assert.equal(first.balance, 12345);
    const [initial] = await categoryRepo.findForUser("owner");
    assert.ok(initial.isInitialAmount);
    assert.equal(initial.label, "Initial Amount");
    const [firstTxn] = await txn.findForUser({ userId: "owner" });
    assert.equal(firstTxn.categoryId, initial.id);
    assert.equal(firstTxn.balanceId, first.id);
    assert.equal(firstTxn.amount, 12345);
    assert.equal(firstTxn.type, "income");
    const changed = await categoryRepo.renameForUser({
      userId: "owner",
      id: initial.id,
      label: "Opening funds",
    });
    assert.equal(changed.category.id, initial.id);
    const second = (
      await balanceRepo.createForUser({
        userId: "owner",
        label: "Savings",
        initialAmount: 42,
      })
    ).balance;
    assert.equal(second.balance, 42);
    assert.equal((await categoryRepo.findForUser("owner")).length, 1);
    assert.ok(
      (await txn.findForUser({ userId: "owner" })).every(
        (row) =>
          row.categoryId === initial.id && row.category === "Opening funds",
      ),
    );
    const third = (
      await balanceRepo.createForUser({
        userId: "owner",
        label: "Empty",
        initialAmount: 0,
      })
    ).balance;
    assert.equal((await txn.findForUser({ userId: "owner" })).length, 2);
    assert.equal(
      (
        await balanceRepo.createForUser({
          userId: "owner",
          label: "Fourth",
          initialAmount: 1,
        })
      ).errorCode,
      "PERSONAL_BALANCE_LIMIT_REACHED",
    );
    assert.equal(
      (
        await balanceRepo.renameForUser({
          userId: "owner",
          id: first.id,
          label: "Savings",
        })
      ).errorType,
      409,
    );
    const renamed = await balanceRepo.renameForUser({
      userId: "owner",
      id: first.id,
      label: "Cash wallet",
    });
    assert.equal(renamed.balance.id, first.id);
    assert.equal(
      (await txn.findById(firstTxn._id, "owner")).balance,
      "Cash wallet",
    );

    const categoryInput = {
      userId: "owner",
      label: "Food",
      idempotencyKey: "category-food",
    };
    const food = (await categoryRepo.createForUser(categoryInput)).category;
    const replayCategory = await categoryRepo.createForUser(categoryInput);
    assert.ok(replayCategory.replay);
    assert.equal(replayCategory.category.id, food.id);
    assert.equal(
      (await categoryRepo.createForUser({ ...categoryInput, label: "Other" }))
        .errorType,
      409,
    );
    assert.equal(
      (
        await categoryRepo.createForUser({
          ...categoryInput,
          idempotencyKey: "category-duplicate",
        })
      ).errorType,
      409,
    );
    assert.equal(
      (
        await database
          .select()
          .from(idempotencyKeys)
          .where(eq(idempotencyKeys.key, "category-duplicate"))
      ).length,
      0,
    );
    const foreign = (
      await categoryRepo.createForUser({
        userId: "other",
        label: "Private",
        idempotencyKey: "category-food",
      })
    ).category;
    const input = {
      userId: "owner",
      balanceId: first.id,
      categoryId: food.id,
      amount: 25,
      type: "expense",
      date: new Date(),
      idempotencyKey: "food-transaction",
    };
    const created = (await txn.create(input)).transaction;
    assert.equal(created.categoryId, food.id);
    assert.equal((await txn.create(input)).replay, true);
    assert.equal(
      (await txn.create({ ...input, categoryId: initial.id })).errorType,
      409,
    );
    assert.equal(
      (
        await txn.create({
          ...input,
          categoryId: foreign.id,
          idempotencyKey: "access-denied",
        })
      ).errorType,
      404,
    );
    assert.equal(
      (
        await database
          .select()
          .from(idempotencyKeys)
          .where(eq(idempotencyKeys.key, "access-denied"))
      ).length,
      0,
    );
    assert.equal(
      (
        await txn.updateForUser({
          transactionId: created._id,
          userId: "owner",
          updateData: { categoryId: foreign.id },
        })
      ).errorType,
      404,
    );
    const updated = await txn.updateForUser({
      transactionId: created._id,
      userId: "owner",
      updateData: { categoryId: initial.id },
    });
    assert.equal(updated.categoryId, initial.id);
    assert.equal(
      (
        await categoryRepo.renameForUser({
          userId: "owner",
          id: foreign.id,
          label: "Forbidden",
        })
      ).errorType,
      404,
    );
    assert.equal(
      (await categoryRepo.deleteForUser({ userId: "owner", id: foreign.id }))
        .errorType,
      404,
    );
    assert.equal(
      (await balanceRepo.deleteForUser({ userId: "other", id: first.id }))
        .errorType,
      404,
    );
    assert.equal(
      (await categoryRepo.deleteForUser({ userId: "owner", id: food.id }))
        .deleted,
      true,
    );
    assert.equal(
      (await categoryRepo.createForUser(categoryInput)).errorType,
      409,
    );
    assert.equal(
      (await balanceRepo.deleteForUser({ userId: "owner", id: third.id }))
        .deleted,
      true,
    );
    await txn.softDeleteForUser({
      transactionId: firstTxn._id,
      userId: "owner",
      deletedAt: new Date(),
    });
    await txn.softDeleteForUser({
      transactionId: created._id,
      userId: "owner",
      deletedAt: new Date(),
    });
    assert.equal(
      (await balanceRepo.deleteForUser({ userId: "owner", id: first.id }))
        .errorCode,
      "BALANCE_HAS_TRANSACTIONS",
    );
    assert.equal(
      (await categoryRepo.deleteForUser({ userId: "owner", id: initial.id }))
        .errorCode,
      "CATEGORY_HAS_TRANSACTIONS",
    );
    assert.equal(
      (
        await database
          .select()
          .from(categories)
          .where(eq(categories.isInitialAmount, true))
      ).length,
      1,
    );
    assert.equal((await database.select().from(transactions)).length, 3);
    assert.equal((await database.select().from(balances)).length, 2);
  } finally {
    await engine.close();
  }
});
