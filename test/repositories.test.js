import test from "node:test";
import assert from "node:assert/strict";
import { dbOperation } from "../src/utilis/advanceFunctions.js";
import { createUserRepository } from "../src/repositories/user.js";
import { createTransactionRepository } from "../src/repositories/transaction.js";
import { createTransactionService, updateTransactionService } from "../src/services/transaction.js";

test("user repository returns the database result", async () => {
    const expectedUser = { _id: "user-1", name: "Test User" };
    let receivedQuery;
    const repository = createUserRepository({
        model: {
            findOne(query) {
                receivedQuery = query;
                return { lean: async () => expectedUser };
            }
        },
        runDbOperation: dbOperation
    });

    assert.equal(await repository.findById("user-1"), expectedUser);
    assert.deepEqual(receivedQuery, { _id: "user-1" });
});

test("repositories keep database errors behind the existing safe error message", async () => {
    const repository = createTransactionRepository({
        model: {
            findOne() {
                return { lean: async () => { throw new Error("database connection details"); } };
            }
        },
        runDbOperation: dbOperation
    });

    await assert.rejects(
        repository.findByIdempotencyKey("request-1"),
        (error) => error.message === "Failed to check idempotency key" && error.statusCode === 500
    );
});

test("transaction service preserves idempotency replay handling through the repository", async () => {
    const duplicateKeyError = Object.assign(new Error("duplicate key"), { code: 11000 });
    const existingTransaction = { _id: "transaction-1", idempotencyKey: "request-1" };
    const balanceCache = {};
    const result = await createTransactionService({
        userId: "user-1",
        amount: 10,
        type: "income",
        date: new Date("2026-01-01T00:00:00.000Z"),
        category: "salary",
        idempotencyKey: "request-1"
    }, {
        transactionRepository: {
            create: async () => { throw duplicateKeyError; },
            findByIdempotencyKey: async () => existingTransaction
        },
        balanceCache,
        ensureBalanceCache: async (userId) => { balanceCache[userId] = { balance: 0 }; },
        updateCacheBalance: async () => assert.fail("replays must not update the balance")
    });

    assert.equal(result.success, true);
    assert.equal(result.replay, true);
    assert.equal(result.data.transactionData, existingTransaction);
});

test("transaction service maps database write failures to the existing 500 response", async () => {
    const balanceCache = {};
    await assert.rejects(
        createTransactionService({
            userId: "user-1",
            amount: 10,
            type: "income",
            date: new Date("2026-01-01T00:00:00.000Z"),
            category: "salary",
            idempotencyKey: "request-2"
        }, {
            transactionRepository: { create: async () => { throw new Error("database connection details"); } },
            balanceCache,
            ensureBalanceCache: async (userId) => { balanceCache[userId] = { balance: 0 }; },
            updateCacheBalance: async () => {}
        }),
        (error) => error.message === "Failed to record the transaction" && error.statusCode === 500
    );
});

test("transaction updates only match active transactions owned by the user", async () => {
    let receivedQuery;
    const repository = createTransactionRepository({
        model: {
            findOneAndUpdate(query) {
                receivedQuery = query;
                return Promise.resolve(null);
            }
        },
        runDbOperation: dbOperation
    });
    assert.equal(await repository.updateForUser({ transactionId: "transaction-1", userId: "user-1", updateData: { amount: 12 } }), null);
    assert.deepEqual(receivedQuery, { _id: "transaction-1", userId: "user-1", deletedAt: null });
});

test("editing a deleted transaction rejects without writing or changing balance", async () => {
    const result = await updateTransactionService({
        userId: "user-1",
        transaction: { _id: "transaction-1", amount: 10, type: "income", deletedAt: new Date() },
        payload: { amount: 20 }
    }, {
        transactionRepository: { updateForUser: async () => assert.fail("must not write") },
        ensureBalanceCache: async () => assert.fail("must not initialize balance"),
        updateCacheBalance: async () => assert.fail("must not change balance")
    });
    assert.equal(result.success, false);
    assert.equal(result.errorType, 400);
});

test("editing a transaction concurrently deleted rejects without changing balance", async () => {
    const result = await updateTransactionService({
        userId: "user-1",
        transaction: { _id: "transaction-1", amount: 10, type: "income", deletedAt: null },
        payload: { amount: 20 }
    }, {
        transactionRepository: { updateForUser: async () => null },
        ensureBalanceCache: async () => {},
        updateCacheBalance: async () => assert.fail("must not change balance")
    });
    assert.equal(result.success, false);
    assert.equal(result.errorType, 400);
});
