import { createHash } from "node:crypto";
import { and, eq, isNull, inArray, desc, sql } from "drizzle-orm";
import { db } from "../config/postgres.js";
import {
    users,
    balances,
    categories,
    transactions,
    idempotencyKeys,
} from "../schema/postgres.js";
import { normalizeCategory } from "../utilis/category.js";
import { dbOperation } from "../utilis/advanceFunctions.js";

export const asPaiseNumber = (value) => {
    const n = Number(value);
    if (!Number.isSafeInteger(n))
        throw new RangeError("Amount exceeds safe JSON integer range");
    return n;
};

const sign = (amount, type) => (type === "income" ? amount : -amount);

const view = ({ transaction: t, category, idempotencyKey }) => {
    const { id, idempotencyKeyId, idempotencyType, amount, ...rest } = t;
    return {
        _id: id,
        ...rest,
        amount: asPaiseNumber(amount),
        category,
        balance: "Online",
        idempotencyKey,
    };
};

const selectRows = (database) =>
    database
        .select({
            transaction: transactions,
            category: categories.label,
            idempotencyKey: idempotencyKeys.key,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .innerJoin(
            idempotencyKeys,
            eq(idempotencyKeys.id, transactions.idempotencyKeyId),
);

const getCategory = async (tx, userId, value, requestKey) => {
    const { key, label } = normalizeCategory(value);
    const [existing] = await tx
        .select()
        .from(categories)
        .where(and(eq(categories.userId, userId), eq(categories.key, key)));
    if (existing) return existing.id;

    // Called under the user row lock. A create request can create two different resources with the same key,
    // scoped to their own operation types. PATCH has no idempotency key and keeps the optional link null.
    let idempotencyKeyId = null;
    if (requestKey !== undefined) {
        const hash = createHash("sha256")
            .update(JSON.stringify([key, label]))
            .digest("hex");

        const [categoryKey] = await tx
            .insert(idempotencyKeys)
            .values({ userId, key: requestKey, type: "category", hash })
            .returning();
        idempotencyKeyId = categoryKey.id;
    }
    const [created] = await tx
        .insert(categories)
        .values({ userId, key, label, idempotencyKeyId })
        .returning();
    return created.id;
};

const lockUser = async (tx, userId) => {
    const [u] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .for("update");
    return !!u;
};

const getBalance = async (tx, userId, balanceType= "online") => {
    const [b] = await tx
        .select()
        .from(balances)
        .where(and(eq(balances.userId, userId), eq(balances.key, balanceType)));
    if (!b) throw new Error(`${balanceType} balance missing for user`);
    return b;
};

const adjustBalance = async (tx, id, delta) => {
    const [b] = await tx
        .update(balances)
        .set({ balance: sql`${balances.balance} + ${delta.toString()}::bigint` })
        .where(eq(balances.id, id))
        .returning({ balance: balances.balance });
    asPaiseNumber(b.balance);
};

const hashInput = (i) =>
    createHash("sha256")
        .update(
            JSON.stringify([
                i.amount,
                i.type,
                i.date.toISOString(),
                normalizeCategory(i.category).key,
                i.description ?? null,
            ]),
        )
        .digest("hex");

export const createTransactionRepository = ({ database, runDbOperation }) => ({
    findById: (id, userId) =>
        runDbOperation(async () => {
            const [r] = await selectRows(database).where(
                and(
                    eq(transactions.id, id),
                    eq(transactions.userId, userId),
                    isNull(transactions.deletedAt),
                ),
            );
            return r ? view(r) : null;
        }, "Failed to retrieve transaction record"),

    findForUser: ({ userId, type, category }) =>
        runDbOperation(
            async () =>
                (
                    await selectRows(database)
                        .where(
                            and(
                                eq(transactions.userId, userId),
                                isNull(transactions.deletedAt),
                                type ? eq(transactions.type, type) : undefined,
                                category
                                    ? eq(categories.key, normalizeCategory(category).key)
                                    : undefined,
                            ),
                        )
                        .orderBy(desc(transactions.date))
                ).map(view),
            "Failed to fetch transactions",
        ),

    create: (input) =>
        runDbOperation(
            () =>
                database.transaction(async (tx) => {
                    if (!(await lockUser(tx, input.userId)))
                        return { errorType: 400, message: "User profile is required" };
                    const hash = hashInput(input);
                    const [existing] = await tx
                        .select()
                        .from(idempotencyKeys)
                        .where(
                            and(
                                eq(idempotencyKeys.userId, input.userId),
                                eq(idempotencyKeys.key, input.idempotencyKey),
                                eq(idempotencyKeys.type, "transaction"),
                            ),
                        );
                    if (existing) {
                        if (existing.hash !== hash){
                            return {
                                errorType: 409,
                                message: "Idempotency key reused with different input",
                            };
                        }
                        const [r] = await selectRows(tx).where(
                            eq(transactions.idempotencyKeyId, existing.id),
                        );
                        if (!r) throw new Error("Missing idempotent transaction");
                        return { transaction: view(r), replay: true };
                    }
                    const b = await getBalance(tx, input.userId);
                    const amount = BigInt(input.amount);
                    if (input.type === "expense" && b.balance < amount)
                        return {
                            errorType: 400,
                            message: "Insufficient balance for this expense transaction",
                        };
                    const categoryId = await getCategory(
                        tx,
                        input.userId,
                        input.category,
                        input.idempotencyKey,
                    );
                    const [key] = await tx
                        .insert(idempotencyKeys)
                        .values({
                            userId: input.userId,
                            key: input.idempotencyKey,
                            type: "transaction",
                            hash,
                        })
                        .returning({ id: idempotencyKeys.id });
                    const [row] = await tx
                        .insert(transactions)
                        .values({
                            userId: input.userId,
                            balanceId: b.id,
                            categoryId,
                            idempotencyKeyId: key.id,
                            amount,
                            type: input.type,
                            date: input.date,
                            description: input.description,
                        })
                        .returning({ id: transactions.id });
                    await adjustBalance(tx, b.id, sign(amount, input.type));
                    const [r] = await selectRows(tx).where(eq(transactions.id, row.id));
                    return { transaction: view(r), replay: false };
                }),
            "Failed to record the transaction",
        ),

    updateForUser: ({ transactionId, userId, updateData }) =>
        runDbOperation(
            () =>
                database.transaction(async (tx) => {
                    if (!(await lockUser(tx, userId))) return null;
                    const [old] = await tx
                        .select()
                        .from(transactions)
                        .where(
                            and(
                                eq(transactions.id, transactionId),
                                eq(transactions.userId, userId),
                                isNull(transactions.deletedAt),
                            ),
                        );
                    if (!old) return null;
                    const changes = { updatedAt: new Date() };
                    if (updateData.description !== undefined)
                        changes.description = updateData.description;
                    if (updateData.category !== undefined) {
                        const categoryId = await getCategory(
                            tx,
                            userId,
                            updateData.category,
                        );
                        changes.categoryId = categoryId; 
                    }
                    if (updateData.amount !== undefined) {
                        changes.amount = BigInt(updateData.amount);
                        await adjustBalance(
                            tx,
                            old.balanceId,
                            sign(changes.amount - old.amount, old.type),
                        );
                    }
                    await tx
                        .update(transactions)
                        .set(changes)
                        .where(
                            and(
                                eq(transactions.id, transactionId),
                                eq(transactions.userId, userId),
                                isNull(transactions.deletedAt),
                            ),
                        );
                    const [r] = await selectRows(tx).where(
                        eq(transactions.id, transactionId),
                    );
                    return view(r);
                }),
            "Failed to update the transaction record",
        ),

    softDeleteForUser: ({ transactionId, userId, deletedAt }) =>
        runDbOperation(
            () =>
                database.transaction(async (tx) => {
                    if (!(await lockUser(tx, userId))) return false;
                    const [old] = await tx
                        .update(transactions)
                        .set({ deletedAt, updatedAt: deletedAt })
                        .where(
                            and(
                                eq(transactions.id, transactionId),
                                eq(transactions.userId, userId),
                                isNull(transactions.deletedAt),
                            ),
                        )
                        .returning({balanceId: transactions.balanceId, amount: transactions.amount, type: transactions.type});
                    if (!old) return false;
                    await adjustBalance(tx, old.balanceId, -sign(old.amount, old.type));
                    return true;
                }),
            "Failed to delete the transaction record",
        ),

    softDeleteLabTransactions: ({ userId, labCategories, deletedAt }) =>
        runDbOperation(
            () =>
                database.transaction(async (tx) => {
                    if (!(await lockUser(tx, userId)))
                        return { modifiedCount: 0, balance: 0 };
                    const cat = await tx
                        .select({ id: categories.id })
                        .from(categories)
                        .where(
                            and(
                                eq(categories.userId, userId),
                                inArray(
                                    categories.key,
                                    labCategories.map((c) => normalizeCategory(c).key),
                                ),
                            ),
                        );
                    const rows = cat.length
                        ? await tx
                            .update(transactions)
                            .set({ deletedAt, updatedAt: deletedAt })
                            .where(
                                and(
                                    eq(transactions.userId, userId),
                                    isNull(transactions.deletedAt),
                                    inArray(
                                        transactions.categoryId,
                                        cat.map((c) => c.id),
                                    ),
                                ),
                            )
                            .returning()
                        : [];
                    const deltas = new Map();
                    for (const r of rows)
                        deltas.set(
                            r.balanceId,
                            (deltas.get(r.balanceId) ?? 0n) - sign(r.amount, r.type),
                        );
                    for (const [id, delta] of deltas) await adjustBalance(tx, id, delta);
                    const [total] = await tx
                        .select({ amount: sql`coalesce(sum(${balances.balance}),0)::text` })
                        .from(balances)
                        .where(eq(balances.userId, userId));
                    return {
                        modifiedCount: rows.length,
                        balance: asPaiseNumber(total.amount),
                    };
                }),
            "Failed to delete lab transactions",
        ),

    getBalanceTotals: (userId) =>
        runDbOperation(
            async () =>
                (
                    await database
                        .select({
                            _id: transactions.type,
                            totalAmount: sql`sum(${transactions.amount})::text`,
                        })
                        .from(transactions)
                        .where(
                            and(
                                eq(transactions.userId, userId),
                                isNull(transactions.deletedAt),
                            ),
                        )
                        .groupBy(transactions.type)
                ).map((r) => ({ ...r, totalAmount: asPaiseNumber(r.totalAmount) })),
            "Failed to fetch balance data",
        ),

    getAnalytics: ({ userId }) =>
        runDbOperation(async () => {
            const rows = await database
                .select({
                    category: categories.label,
                    type: transactions.type,
                    amount: sql`sum(${transactions.amount})::text`,
                    count: sql`count(*)::text`,
                })
                .from(transactions)
                .innerJoin(categories, eq(categories.id, transactions.categoryId))
                .where(
                    and(eq(transactions.userId, userId), isNull(transactions.deletedAt)),
                )
                .groupBy(categories.label, transactions.type);
            let income = 0n,
                expense = 0n,
                count = 0n;
            const categoryMap = new Map();
            for (const r of rows) {
                const n = BigInt(r.amount);
                if (r.type === "income") income += n;
                else expense += n;
                count += BigInt(r.count);
                categoryMap.set(
                    r.category,
                    (categoryMap.get(r.category) ?? 0n) + sign(n, r.type),
                );
            }
            return [
                {
                    totals: [
                        {
                            totalIncome: asPaiseNumber(income),
                            totalExpense: asPaiseNumber(expense),
                            count: asPaiseNumber(count),
                        },
                    ],
                    categoryBreakdown: [...categoryMap]
                        .sort((a, b) =>
                            a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] > b[1] ? -1 : 1,
                        )
                        .map(([_id, n]) => ({ _id, netBalance: asPaiseNumber(n) })),
                },
            ];
        }, "Failed to fetch analytics data"),
});

export const transactionRepository = createTransactionRepository({
    database: db,
    runDbOperation: dbOperation,
});
