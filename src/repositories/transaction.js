import { createHash } from "node:crypto";
import { and, eq, isNull, desc, sql, inArray, or } from "drizzle-orm";
import { db } from "../config/postgres.js";
import {
    balances,
    categories,
    transactions,
    idempotencyKeys,
    suggestedTransactions,
} from "../schema/postgres.js";
import { SettingsRejected, owned, hashPayload } from "./settingsHelpers.js";
import { lockSuggestedUser, assertSuggestedLimit, insertSuggested, findRequestKey } from "./suggestedHelpers.js";
import { lockOwnedOccasions, insertOccasionEntries } from "./occasionHelpers.js";
import { totalForExpense, expenseSummary, reimbursedForTransaction } from "./reimbursementHelpers.js";
import { normalizeCategory } from "../utilis/category.js";
import { dbOperation } from "../utilis/advanceFunctions.js";
import { asPaiseNumber } from "../utilis/paise.js";
import { encodeTransactionCursor, TRANSACTION_PAGE_SIZE } from "../utilis/transactionPagination.js";
export { asPaiseNumber } from "../utilis/paise.js";

const sign = (amount, type) => (type === "income" ? amount : -amount);

const view = ({ transaction: t, category, balance, idempotencyKey, reimbursedPaise }) => {
    const { id, idempotencyKeyId, idempotencyType, amount, ...rest } = t;
    return {
        _id: id,
        ...rest,
        amount: asPaiseNumber(amount),
        ...expenseSummary(t, reimbursedPaise),
        category,
        balance,
        idempotencyKey,
    };
};

const selectRows = (database, extra = {}) =>
    database
        .select({
            transaction: transactions,
            category: categories.label,
            balance: balances.label,
            idempotencyKey: idempotencyKeys.key,
            reimbursedPaise: reimbursedForTransaction,
            ...extra,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .innerJoin(balances, eq(balances.id, transactions.balanceId))
        .innerJoin(
            idempotencyKeys,
            eq(idempotencyKeys.id, transactions.idempotencyKeyId),
        );

const getCategory = async (tx, userId, value, requestKey) => {
    const { key, label } = normalizeCategory(value);
    const find = () =>
        tx
            .select()
            .from(categories)
            .where(and(eq(categories.userId, userId), eq(categories.key, key)))
            .for("key share");

    const [existing] = await find();
    if (existing) return existing.id;

    // Different balance locks do not serialize category creation for this user.
    // Only the winning insert creates a category idempotency record.
    const [created] = await tx
        .insert(categories)
        .values({ userId, key, label })
        .onConflictDoNothing({ target: [categories.userId, categories.key] })
        .returning({ id: categories.id });
    if (!created) {
        const [winner] = await find();
        if (!winner) throw new Error("Missing concurrently created category");
        return winner.id;
    }

    if (requestKey !== undefined) {
        const hash = createHash("sha256")
            .update(JSON.stringify([key, label]))
            .digest("hex");
        const [categoryKey] = await tx
            .insert(idempotencyKeys)
            .values({ userId, key: requestKey, type: "category", hash })
            .returning({ id: idempotencyKeys.id });
        await tx
            .update(categories)
            .set({ idempotencyKeyId: categoryKey.id })
            .where(
                and(
                    eq(categories.userId, userId),
                    eq(categories.id, created.id),
                ),
            );
    }
    return created.id;
};

const findOwnedCategory = async (tx, userId, categoryId) => {
    const [category] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(
            and(eq(categories.userId, userId), eq(categories.id, categoryId)),
        )
        .for("key share");
    return category?.id ?? null;
};

const lockBalance = async (tx, userId, balanceId) => {
    const [balance] = await tx
        .select()
        .from(balances)
        .where(and(eq(balances.userId, userId), eq(balances.id, balanceId)))
        .for("update");
    return balance;
};

const adjustBalance = async (tx, userId, id, delta) => {
    const [b] = await tx
        .update(balances)
        .set({
            balance: sql`${balances.balance} + ${delta.toString()}::bigint`,
        })
        .where(and(eq(balances.userId, userId), eq(balances.id, id)))
        .returning({ balance: balances.balance });
    return asPaiseNumber(b.balance);
};

const activeTransaction = (transactionId, userId) =>
    and(
        eq(transactions.id, transactionId),
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt),
    );

// Balance IDs are immutable on PATCH. Determine the balance first, then
// acquire its lock and re-read the current transaction under that lock.
const lockTransactionBalance = async (tx, transactionId, userId) => {
    const [ref] = await tx
        .select({ balanceId: transactions.balanceId })
        .from(transactions)
        .where(activeTransaction(transactionId, userId));
    if (!ref) return null;
    const b = await lockBalance(tx, userId, ref.balanceId);
    if (!b) return null;
    const [old] = await tx
        .select()
        .from(transactions)
        .where(activeTransaction(transactionId, userId));
    return old ?? null;
};

class TransactionRejected extends Error {
    constructor(errorType, message) {
        super(message);
        this.result = { errorType, message };
    }
}

const hashInput = (i) =>
    createHash("sha256")
        .update(
            JSON.stringify([
                i.balanceId,
                i.amount,
                i.type,
                i.date.toISOString(),
                i.categoryId
                    ? ["categoryId", i.categoryId]
                    : normalizeCategory(i.category).key,
                i.description ?? null,
                ...(i.saveAsSuggested ? ["saveAsSuggested"] : []),
                ...(i.occasionIds?.length ? [["occasions", [...new Set(i.occasionIds)].sort()]] : []),
            ]),
        )
        .digest("hex");

const createWithinTransaction = async (tx, input, requestHash) => {
    const b = await lockBalance(
        tx,
        input.userId,
        input.balanceId,
    );
    if (!b)
        return { errorType: 404, message: "Balance not found" };
    const hash = requestHash ?? hashInput({ ...input, balanceId: b.id });

    // The unique key is scoped to the user and operation, not the
    // balance. Atomically claim it even when two different
    // balances are locked. A loser reads the committed winner.
    const [key] = await tx
        .insert(idempotencyKeys)
        .values({
            userId: input.userId,
            key: input.idempotencyKey,
            type: "transaction",
            hash,
        })
        .onConflictDoNothing({
            target: [
                idempotencyKeys.userId,
                idempotencyKeys.type,
                idempotencyKeys.key,
            ],
        })
        .returning({ id: idempotencyKeys.id });
    if (!key) {
        const [existing] = await tx
            .select()
            .from(idempotencyKeys)
            .where(
                and(
                    eq(idempotencyKeys.userId, input.userId),
                    eq(
                        idempotencyKeys.key,
                        input.idempotencyKey,
                    ),
                    eq(idempotencyKeys.type, "transaction"),
                ),
            );
        if (!existing)
            throw new Error("Missing idempotency record");
        if (existing.hash !== hash) {
            return {
                errorType: 409,
                message:
                    "Idempotency key reused with different input",
            };
        }
        const [r] = await selectRows(tx).where(
            and(
                eq(transactions.userId, input.userId),
                eq(transactions.idempotencyKeyId, existing.id),
            ),
        );
        if (!r)
            throw new Error("Missing idempotent transaction");

        return {
            transaction: view(r),
            balancePaise: asPaiseNumber(b.balance),
            replay: true,
        };
    }
    if (input.saveAsSuggested) await assertSuggestedLimit(tx, input.userId);
    const selectedCategoryId = input.categoryId
        ? await findOwnedCategory(
              tx,
              input.userId,
              input.categoryId,
          )
        : null;
    if (input.categoryId && !selectedCategoryId)
        throw new TransactionRejected(
            404,
            "Category not found",
        );
    const amount = BigInt(input.amount);
    if (input.type === "expense" && b.balance < amount) {
        // Roll back the newly claimed key as well as all writes.
        throw new TransactionRejected(
            400,
            "Insufficient balance for this expense transaction",
        );
    }
    const categoryId =
        selectedCategoryId ??
        (await getCategory(
            tx,
            input.userId,
            input.category,
            input.idempotencyKey,
        ));
    if (!categoryId)
        throw new TransactionRejected(
            404,
            "Category not found",
        );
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
    if (input.saveAsSuggested) {
        await insertSuggested(tx, {
            userId: input.userId, balanceId: b.id, categoryId,
            type: input.type, defaultAmount: input.amount, description: input.description,
        });
    }
    if (input.occasionIds?.length) await insertOccasionEntries(tx, [...new Set(input.occasionIds)].sort().map((occasionId) => ({ userId: input.userId, occasionId, transactionId: row.id })));
    const balancePaise = await adjustBalance(
        tx,
        input.userId,
        b.id,
        sign(amount, input.type),
    );
    const [r] = await selectRows(tx).where(
        eq(transactions.id, row.id),
    );
    return {
        transaction: view(r),
        balancePaise,
        replay: false,
    };
};

// Resolve an already committed use before consulting the mutable template.
// This also preserves replay semantics if the template has been deleted.
async function priorTransactionRequest(tx, userId, key, hash) {
    const existing = await findRequestKey(tx, userId, "transaction", key);
    if (!existing) return null;
    if (existing.hash !== hash) {
        return { errorType: 409, message: "Idempotency key reused with different input" };
    }
    const [r] = await selectRows(tx).where(and(
        eq(transactions.userId, userId), eq(transactions.idempotencyKeyId, existing.id)
    ));
    if (!r) throw new Error("Missing idempotent transaction");
    const [b] = await tx.select({ balance: balances.balance }).from(balances)
        .where(owned(balances, userId, r.transaction.balanceId));
    if (!b) throw new Error("Missing transaction balance");
    return {
        transaction: view(r), balancePaise: asPaiseNumber(b.balance), replay: true,
    };
}

const createGuarded = (database, runDbOperation, operation) =>
    runDbOperation(async () => {
        try { return await database.transaction(operation); }
        catch (error) {
            if (error instanceof TransactionRejected || error instanceof SettingsRejected)
                return error.result;
            throw error;
        }
    }, "Failed to record the transaction");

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
                                    ? eq(
                                          categories.key,
                                          normalizeCategory(category).key,
                                      )
                                    : undefined,
                            ),
                        )
                        .orderBy(desc(transactions.date))
                ).map(view),
            "Failed to fetch transactions",
        ),

    findPageForUser: (input) =>
        runDbOperation(async () => {
            const { userId, type, balanceId, categoryIds, search, startDate, endDate, timeZone, boundary } = input;
            if (balanceId) {
                const [balance] = await database.select({ id: balances.id }).from(balances)
                    .where(owned(balances, userId, balanceId));
                if (!balance) return { errorType: 404, message: "Balance not found" };
            }
            if (categoryIds?.length) {
                const found = await database.select({ id: categories.id }).from(categories)
                    .where(and(eq(categories.userId, userId), inArray(categories.id, categoryIds)));
                if (found.length !== categoryIds.length) return { errorType: 404, message: "Category not found" };
            }
            // Literal partial search (not SQL wildcard input); the category is the
            // displayed transaction label, since the ledger has no title column.
            const pattern = search ? `%${search.replace(/[!%_]/g, "!$&")}%` : null;
            let rows;
            try {
                rows = await selectRows(database, {
                    // PostgreSQL timestamps can be more precise than JS Date.
                    cursorDate: sql`to_char(${transactions.date} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
                })
                    .where(and(
                        eq(transactions.userId, userId),
                        isNull(transactions.deletedAt),
                        // Whole local-calendar days; half-open interval handles DST.
                        sql`${transactions.date} >= (${startDate}::date::timestamp AT TIME ZONE ${timeZone})`,
                        sql`${transactions.date} < ((${endDate}::date + 1)::timestamp AT TIME ZONE ${timeZone})`,
                        type ? eq(transactions.type, type) : undefined,
                        balanceId ? eq(transactions.balanceId, balanceId) : undefined,
                        categoryIds?.length ? inArray(transactions.categoryId, categoryIds) : undefined,
                        pattern ? or(
                            sql`${transactions.description} ILIKE ${pattern} ESCAPE '!'`,
                            sql`${categories.label} ILIKE ${pattern} ESCAPE '!'`,
                        ) : undefined,
                        boundary ? sql`(${transactions.date}, ${transactions.id}) < (${boundary.date}::timestamptz, ${boundary.id}::uuid)` : undefined,
                    ))
                    .orderBy(sql`${transactions.date} DESC NULLS LAST`, sql`${transactions.id} DESC NULLS LAST`)
                    .limit(TRANSACTION_PAGE_SIZE + 1);
            } catch (error) {
                // A client/browser may support a newer IANA name than the DB.
                if (error.code === "22023" || error.cause?.code === "22023")
                    return { errorType: 400, message: "Invalid time zone" };
                throw error;
            }
            const hasMore = rows.length > TRANSACTION_PAGE_SIZE;
            const items = rows.slice(0, TRANSACTION_PAGE_SIZE);
            const last = items.at(-1);
            return {
                transactions: items.map(view),
                hasMore,
                nextCursor: hasMore ? encodeTransactionCursor(last.cursorDate, last.transaction.id, input) : null,
            };
        }, "Failed to fetch transaction page"),

    create: (input) =>
        createGuarded(database, runDbOperation, async (tx) => {
            if (input.saveAsSuggested) await lockSuggestedUser(tx, input.userId);
            if (input.occasionIds?.length) {
                const hash = hashInput(input);
                const replay = await priorTransactionRequest(tx, input.userId, input.idempotencyKey, hash);
                if (replay) return replay;
                try {
                    await lockOwnedOccasions(tx, input.userId, input.occasionIds);
                } catch (error) {
                    // A concurrent successful request may have been followed by
                    // occasion deletion before this retry got its lock.
                    if (error instanceof SettingsRejected) {
                        const retry = await priorTransactionRequest(tx, input.userId, input.idempotencyKey, hash);
                        if (retry) return retry;
                    }
                    throw error;
                }
                return createWithinTransaction(tx, input, hash);
            }
            return createWithinTransaction(tx, input);
        }),

    createFromSuggested: ({ userId, id, amount, idempotencyKey }) =>
        createGuarded(database, runDbOperation, async (tx) => {
            // Same user lock as template editing/deletion. No user lock is
            // taken by normal ledger writes unless saving a new template.
            await lockSuggestedUser(tx, userId);
            const hash = hashPayload(["use-suggested", id, amount ?? "default"]);
            const replay = await priorTransactionRequest(tx, userId, idempotencyKey, hash);
            if (replay) return replay;
            const [template] = await tx.select().from(suggestedTransactions)
                .where(owned(suggestedTransactions, userId, id));
            if (!template) return { errorType: 404, message: "Suggested transaction not found" };
            const actualAmount = amount ?? asPaiseNumber(template.defaultAmount);
            if (actualAmount < 1 || actualAmount > 100000000000)
                return { errorType: 400, message: "Invalid suggested transaction amount" };
            const now = new Date();
            return createWithinTransaction(tx, {
                userId, idempotencyKey, amount: actualAmount,
                balanceId: template.balanceId, categoryId: template.categoryId,
                type: template.type, description: template.description,
                date: now,
            }, hash);
        }),

    updateForUser: ({ transactionId, userId, updateData }) =>
        runDbOperation(
            () =>
                database.transaction(async (tx) => {
                    const old = await lockTransactionBalance(
                        tx,
                        transactionId,
                        userId,
                    );
                    if (!old) return null;
                    // Original balance is already locked, so reimbursements for
                    // this expense cannot concurrently change the active total.
                    if (old.type === "expense" && updateData.amount !== undefined &&
                        BigInt(updateData.amount) < await totalForExpense(tx,userId,transactionId))
                        return {errorType:409,errorCode:"EXPENSE_BELOW_REIMBURSEMENTS",message:"Expense cannot be reduced below active reimbursements"};
                    const changes = { updatedAt: new Date() };
                    if (updateData.description !== undefined)
                        changes.description = updateData.description;
                    if (updateData.categoryId !== undefined) {
                        const categoryId = await findOwnedCategory(
                            tx,
                            userId,
                            updateData.categoryId,
                        );
                        if (!categoryId)
                            return {
                                errorType: 404,
                                message: "Category not found",
                            };
                        changes.categoryId = categoryId;
                    } else if (updateData.category !== undefined) {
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
                            userId,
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
                    const current = await lockTransactionBalance(tx,transactionId,userId);
                    if (!current) return false;
                    if(current.type==="expense" && await totalForExpense(tx,userId,transactionId)>0n)
                        return {errorType:409,errorCode:"EXPENSE_HAS_REIMBURSEMENTS",message:"Delete active reimbursements before deleting this expense"};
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
                        .returning({
                            balanceId: transactions.balanceId,
                            amount: transactions.amount,
                            type: transactions.type,
                        });
                    if (!old) return false;
                    await adjustBalance(
                        tx,
                        userId,
                        old.balanceId,
                        -sign(old.amount, old.type),
                    );
                    return true;
                }),
            "Failed to delete the transaction record",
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
                ).map((r) => ({
                    ...r,
                    totalAmount: asPaiseNumber(r.totalAmount),
                })),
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
                    reimbursed: sql`coalesce(sum((${reimbursedForTransaction})::numeric),0)::text`,
                })
                .from(transactions)
                .innerJoin(
                    categories,
                    eq(categories.id, transactions.categoryId),
                )
                .where(
                    and(
                        eq(transactions.userId, userId),
                        isNull(transactions.deletedAt),
                    ),
                )
                .groupBy(categories.label, transactions.type);
            let income = 0n,
                expense = 0n,
                reimbursed = 0n,
                count = 0n;
            const categoryMap = new Map();
            for (const r of rows) {
                const n = BigInt(r.amount);
                if (r.type === "income") income += n;
                else { expense += n; reimbursed += BigInt(r.reimbursed); }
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
                            totalReimbursedPaise: asPaiseNumber(reimbursed),
                            netExpensePaise: asPaiseNumber(expense-reimbursed),
                            count: asPaiseNumber(count),
                        },
                    ],
                    categoryBreakdown: [...categoryMap]
                        .sort((a, b) =>
                            a[1] === b[1]
                                ? a[0].localeCompare(b[0])
                                : a[1] > b[1]
                                  ? -1
                                  : 1,
                        )
                        .map(([_id, n]) => ({
                            _id,
                            netBalance: asPaiseNumber(n),
                        })),
                },
            ];
        }, "Failed to fetch analytics data"),
});

export const transactionRepository = createTransactionRepository({
    database: db,
    runDbOperation: dbOperation,
});
