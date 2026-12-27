import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../config/postgres.js";
import { labBalances, labTransactions } from "../schema/postgres.js";
import { dbOperation } from "../utilis/advanceFunctions.js";
import { asPaiseNumber } from "../utilis/paise.js";

const sign = (amount, type) => (type === "income" ? amount : -amount);

const transactionView = ({
  id,
  userId,
  category,
  amount,
  type,
  date,
  description,
  idempotencyKey,
}) => ({
  _id: id,
  userId,
  category,
  amount: asPaiseNumber(amount),
  type,
  date,
  description,
  idempotencyKey,
});

const hashInput = ({ amount, type, date, category, description }) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        amount,
        type,
        date.toISOString(),
        category,
        description ?? null,
      ]),
    )
    .digest("hex");

const lockBalance = async (tx, userId, lockMode = "wait") => {
  const query = tx
    .select()
    .from(labBalances)
    .where(eq(labBalances.userId, userId));
  const rows =
    lockMode === "nowait"
      ? await query.for("update", { noWait: true })
      : await query.for("update");
  return rows[0] ?? null;
};

const updateBalance = async (tx, userId, delta) => {
  const [updated] = await tx
    .update(labBalances)
    .set({ balance: sql`${labBalances.balance} + ${delta.toString()}::bigint` })
    .where(eq(labBalances.userId, userId))
    .returning({ balance: labBalances.balance });
  if (!updated) throw new Error("Lab balance missing for user");
  return asPaiseNumber(updated.balance);
};

const hasSqlState = (error, state) =>
  error?.code === state || error?.cause?.code === state;

export const createLabRepository = ({ database, runDbOperation }) => ({
  getBalanceForUser: (userId) =>
    runDbOperation(async () => {
      const [balance] = await database
        .select({ balance: labBalances.balance })
        .from(labBalances)
        .where(eq(labBalances.userId, userId));
      return balance ? asPaiseNumber(balance.balance) : null;
    }, "Failed to fetch lab balance"),

  createTransaction: (input) =>
    runDbOperation(
      async () => {
        try {
          return await database.transaction(async (tx) => {
            const balance = await lockBalance(
              tx,
              input.userId,
              input.lockMode ?? "wait",
            );
            if (!balance)
              return {
                errorType: 404,
                message: "Lab balance not found",
              };

            const payloadHash = hashInput(input);
            const [existing] = await tx
              .select()
              .from(labTransactions)
              .where(
                and(
                  eq(labTransactions.userId, input.userId),
                  eq(labTransactions.idempotencyKey, input.idempotencyKey),
                ),
              );
            if (existing) {
              if (existing.payloadHash !== payloadHash)
                return {
                  errorType: 409,
                  errorCode: "IDEMPOTENCY_PAYLOAD_MISMATCH",
                  message: "Idempotency key reused with different lab input",
                };
              return {
                transaction: transactionView(existing),
                replay: true,
                balancePaise: asPaiseNumber(balance.balance),
              };
            }

            const amount = BigInt(input.amount);
            if (input.type === "expense" && balance.balance < amount)
              return {
                errorType: 400,
                errorCode: "INSUFFICIENT_LAB_BALANCE",
                message: "Insufficient lab balance for this expense",
              };

            const [created] = await tx
              .insert(labTransactions)
              .values({
                userId: input.userId,
                category: input.category,
                amount,
                type: input.type,
                date: input.date,
                description: input.description ?? null,
                idempotencyKey: input.idempotencyKey,
                payloadHash,
              })
              .returning();
            const balancePaise = await updateBalance(
              tx,
              input.userId,
              sign(amount, input.type),
            );
            return {
              transaction: transactionView(created),
              replay: false,
              balancePaise,
            };
          });
        } catch (error) {
          if (input.lockMode === "nowait" && hasSqlState(error, "55P03"))
            return {
              errorType: 409,
              errorCode: "LAB_LOCK_UNAVAILABLE",
              message: "Lab balance is locked by another request",
            };
          throw error;
        }
      },
      "Failed to create lab transaction",
    ),

  deleteTransaction: ({ transactionId, userId }) =>
    runDbOperation(
      () =>
        database.transaction(async (tx) => {
          const balance = await lockBalance(tx, userId);
          if (!balance) return null;
          const [deleted] = await tx
            .delete(labTransactions)
            .where(
              and(
                eq(labTransactions.id, transactionId),
                eq(labTransactions.userId, userId),
              ),
            )
            .returning({
              amount: labTransactions.amount,
              type: labTransactions.type,
            });
          if (!deleted) return null;
          const balancePaise = await updateBalance(
            tx,
            userId,
            -sign(deleted.amount, deleted.type),
          );
          return { balancePaise };
        }),
      "Failed to delete lab transaction",
    ),

  deleteAllTransactions: (userId) =>
    runDbOperation(
      () =>
        database.transaction(async (tx) => {
          const balance = await lockBalance(tx, userId);
          if (!balance) return null;
          const rows = await tx
            .delete(labTransactions)
            .where(eq(labTransactions.userId, userId))
            .returning({
              amount: labTransactions.amount,
              type: labTransactions.type,
            });
          const delta = rows.reduce(
            (total, row) => total - sign(row.amount, row.type),
            0n,
          );
          const balancePaise = delta
            ? await updateBalance(tx, userId, delta)
            : asPaiseNumber(balance.balance);
          return { deletedCount: rows.length, balancePaise };
        }),
      "Failed to delete lab transactions",
    ),
});

export const labRepository = createLabRepository({
  database: db,
  runDbOperation: dbOperation,
});
