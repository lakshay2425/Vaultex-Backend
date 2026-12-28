import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../config/postgres.js";
import {
  balances,
  transactions,
  reimbursements,
  idempotencyKeys,
} from "../schema/postgres.js";
import { dbOperation } from "../utilis/advanceFunctions.js";
import { asPaiseNumber } from "../utilis/paise.js";
import {
  hashPayload,
  owned,
  errorResult,
  SettingsRejected,
} from "./settingsHelpers.js";
import { findRequestKey } from "./suggestedHelpers.js";
import {
  activeReimbursement,
  totalForExpense,
  expenseSummary,
} from "./reimbursementHelpers.js";

const REIMBURSEMENT_TYPE = "reimbursement";

const reject = (status, message, code) => {
  throw new SettingsRejected(errorResult(status, message, code));
};

const originalNotFound = () => reject(404, "Transaction not found");

const notFound = () => reject(404, "Reimbursement not found");

const limitReached = () =>
  reject(
    409,
    "Total reimbursements cannot exceed the original expense",
    "REIMBURSEMENT_EXCEEDS_EXPENSE",
  );

const insufficient = () =>
  reject(
    409,
    "Insufficient receiving balance to reverse reimbursement",
    "INSUFFICIENT_REIMBURSEMENT_BALANCE",
  );

class RetryBalanceLocks extends Error {}

// All existing normal transactions lock their balance before editing the
// ledger. Reimbursement writes similarly lock the immutable original
// expense balance and all relevant receiving balances, in UUID order.
// Shared original balance serialization protects the cumulative cap even
// with different receiving balances or during expense edits/deletion.
async function lockBalances(tx, userId, ids) {
  const unique = [...new Set(ids)].sort();
  const found = await tx
    .select()
    .from(balances)
    .where(and(eq(balances.userId, userId), inArray(balances.id, unique)))
    .orderBy(asc(balances.id))
    .for("update");
  if (found.length !== unique.length) reject(404, "Balance not found");
  return new Map(found.map((row) => [row.id, row]));
}

const activeOriginal = (userId, transactionId) =>
  and(
    owned(transactions, userId, transactionId),
    isNull(transactions.deletedAt),
  );

async function getOriginal(tx, userId, transactionId) {
  const [row] = await tx
    .select()
    .from(transactions)
    .where(activeOriginal(userId, transactionId));
  if (!row) originalNotFound();
  if (row.type !== "expense")
    reject(400, "Only expense transactions can have reimbursements");
  return row;
}

async function getReimbursement(
  tx,
  userId,
  transactionId,
  id,
  activeOnly = true,
) {
  const [row] = await tx
    .select()
    .from(reimbursements)
    .where(
      and(
        owned(reimbursements, userId, id),
        eq(reimbursements.transactionId, transactionId),
        activeOnly ? isNull(reimbursements.deletedAt) : undefined,
      ),
    );
  if (!row) notFound();
  return row;
}

const view = (row, balance) => ({
  _id: row.id,
  transactionId: row.transactionId,
  balanceId: row.balanceId,
  amount: asPaiseNumber(row.amount),
  source: row.source,
  balance,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  deletedAt: row.deletedAt,
});

async function responseView(tx, transaction, row) {
  const total = await totalForExpense(tx, transaction.userId, transaction.id);
  const [balance] = await tx
    .select({ label: balances.label })
    .from(balances)
    .where(owned(balances, transaction.userId, row.balanceId));
  return {
    reimbursement: view(row, balance.label),
    ...expenseSummary(transaction, total),
  };
}

async function applyDeltas(tx, userId, locked, deltas) {
  // Validate ALL debits before writing any delta. Same receiving balance
  // changes use only the difference; moves debit old and credit new.
  for (const [id, delta] of deltas) {
    if (delta < 0n && locked.get(id).balance + delta < 0n) insufficient();
  }
  for (const [id, delta] of deltas) {
    if (delta === 0n) continue;
    await tx
      .update(balances)
      .set({ balance: sql`${balances.balance} + ${delta.toString()}::bigint` })
      .where(owned(balances, userId, id));
  }
}

async function guarded(database, runDbOperation, operation, message) {
  return runDbOperation(async () => {
    // A concurrent PATCH may move the old receiving balance between the
    // preliminary read and acquiring locks. Roll back and acquire the
    // newly observed lock set from scratch (never lock out of order).
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        return await database.transaction(operation);
      } catch (error) {
        if (error instanceof SettingsRejected) return error.result;
        if (!(error instanceof RetryBalanceLocks)) throw error;
      }
    }
    return errorResult(
      409,
      "Reimbursement changed concurrently; please retry",
      "REIMBURSEMENT_CONCURRENT_EDIT",
    );
  }, message);
}

export const createReimbursementRepository = ({
  database,
  runDbOperation,
}) => ({
  findForExpense: ({ userId, transactionId }) =>
    runDbOperation(async () => {
      // One statement for original, active reimbursements and names provides a
      // coherent summary even when another request commits a credit/reversal.
      const rows = await database
        .select({
          transaction: transactions,
          reimbursement: reimbursements,
          balance: balances.label,
        })
        .from(transactions)
        .leftJoin(
          reimbursements,
          and(
            eq(reimbursements.transactionId, transactions.id),
            eq(reimbursements.userId, transactions.userId),
            isNull(reimbursements.deletedAt),
          ),
        )
        .leftJoin(
          balances,
          and(
            eq(balances.id, reimbursements.balanceId),
            eq(balances.userId, userId),
          ),
        )
        .where(activeOriginal(userId, transactionId))
        .orderBy(desc(reimbursements.createdAt), desc(reimbursements.id));
      if (!rows.length) return errorResult(404, "Transaction not found");
      const original = rows[0].transaction;
      if (original.type !== "expense")
        return errorResult(
          400,
          "Only expense transactions can have reimbursements",
        );
      const active = rows.filter((row) => row.reimbursement);
      const total = active.reduce(
        (sum, row) => sum + row.reimbursement.amount,
        0n,
      );
      return {
        reimbursements: active.map((row) =>
          view(row.reimbursement, row.balance),
        ),
        ...expenseSummary(original, total),
      };
    }, "Failed to list reimbursements"),

  createForExpense: (input) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        const {
          userId,
          transactionId,
          balanceId,
          amount,
          source,
          idempotencyKey,
        } = input;
        const hash = hashPayload([transactionId, balanceId, amount, source]);
        // A committed key is resolved before validating the original request's
        // receiving account. The reimbursement may since have moved to another
        // account (and the old account may have been deleted).
        const prior = await findRequestKey(
          tx,
          userId,
          REIMBURSEMENT_TYPE,
          idempotencyKey,
        );
        if (prior) {
          if (prior.hash !== hash)
            reject(409, "Idempotency key reused with different input");
          const [row] = await tx
            .select()
            .from(reimbursements)
            .where(
              and(
                eq(reimbursements.userId, userId),
                eq(reimbursements.transactionId, transactionId),
                eq(reimbursements.idempotencyKeyId, prior.id),
              ),
            );
          if (!row || row.deletedAt)
            reject(
              409,
              "Reimbursement previously created with this key has been deleted",
              "REIMBURSEMENT_ALREADY_DELETED",
            );
          const preliminary = await getOriginal(tx, userId, transactionId);
          await lockBalances(tx, userId, [preliminary.balanceId]);
          const current = await getReimbursement(
            tx,
            userId,
            transactionId,
            row.id,
            false,
          );
          if (current.deletedAt)
            reject(
              409,
              "Reimbursement previously created with this key has been deleted",
              "REIMBURSEMENT_ALREADY_DELETED",
            );
          const original = await getOriginal(tx, userId, transactionId);
          return {
            ...(await responseView(tx, original, current)),
            replay: true,
          };
        }
        let preliminary, locked;
        try {
          preliminary = await getOriginal(tx, userId, transactionId);
          locked = await lockBalances(tx, userId, [
            preliminary.balanceId,
            balanceId,
          ]);
        } catch (error) {
          // If the same request committed while we were validating references,
          // restart the transaction without holding a partial lock set.
          if (
            error instanceof SettingsRejected &&
            (await findRequestKey(
              tx,
              userId,
              REIMBURSEMENT_TYPE,
              idempotencyKey,
            ))
          )
            throw new RetryBalanceLocks();
          throw error;
        }
        const original = await getOriginal(tx, userId, transactionId);
        const [key] = await tx
          .insert(idempotencyKeys)
          .values({
            userId,
            type: REIMBURSEMENT_TYPE,
            key: idempotencyKey,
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
          const existing = await findRequestKey(
            tx,
            userId,
            REIMBURSEMENT_TYPE,
            idempotencyKey,
          );
          if (!existing || existing.hash !== hash)
            reject(409, "Idempotency key reused with different input");
          const [row] = await tx
            .select()
            .from(reimbursements)
            .where(
              and(
                eq(reimbursements.userId, userId),
                eq(reimbursements.transactionId, transactionId),
                eq(reimbursements.idempotencyKeyId, existing.id),
              ),
            );
          if (!row || row.deletedAt)
            reject(
              409,
              "Reimbursement previously created with this key has been deleted",
              "REIMBURSEMENT_ALREADY_DELETED",
            );
          return { ...(await responseView(tx, original, row)), replay: true };
        }
        const total = await totalForExpense(tx, userId, transactionId);
        if (total + BigInt(amount) > original.amount) limitReached();
        const [row] = await tx
          .insert(reimbursements)
          .values({
            userId,
            transactionId,
            balanceId,
            amount: BigInt(amount),
            source,
            idempotencyKeyId: key.id,
          })
          .returning();
        await applyDeltas(tx, userId, locked, [[balanceId, BigInt(amount)]]);
        return { ...(await responseView(tx, original, row)), replay: false };
      },
      "Failed to create reimbursement",
    ),

  updateForExpense: ({ userId, transactionId, id, ...updates }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        const preliminary = await getOriginal(tx, userId, transactionId);
        const before = await getReimbursement(tx, userId, transactionId, id);
        const locked = await lockBalances(tx, userId, [
          preliminary.balanceId,
          before.balanceId,
          updates.balanceId ?? before.balanceId,
        ]);
        const original = await getOriginal(tx, userId, transactionId);
        const row = await getReimbursement(tx, userId, transactionId, id);
        if (!locked.has(row.balanceId)) throw new RetryBalanceLocks();
        const amount =
          updates.amount === undefined ? row.amount : BigInt(updates.amount);
        const balanceId = updates.balanceId ?? row.balanceId;
        const total = await totalForExpense(tx, userId, transactionId);
        if (total - row.amount + amount > original.amount) limitReached();
        const deltas =
          balanceId === row.balanceId
            ? [[balanceId, amount - row.amount]]
            : [
                [row.balanceId, -row.amount],
                [balanceId, amount],
              ];
        await applyDeltas(tx, userId, locked, deltas);
        const [updated] = await tx
          .update(reimbursements)
          .set({
            balanceId,
            amount,
            source: updates.source ?? row.source,
            updatedAt: new Date(),
          })
          .where(
            and(
              owned(reimbursements, userId, id),
              activeReimbursement(userId, transactionId),
            ),
          )
          .returning();
        return responseView(tx, original, updated);
      },
      "Failed to update reimbursement",
    ),

  deleteForExpense: ({ userId, transactionId, id }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        const preliminary = await getOriginal(tx, userId, transactionId);
        const before = await getReimbursement(tx, userId, transactionId, id);
        const locked = await lockBalances(tx, userId, [
          preliminary.balanceId,
          before.balanceId,
        ]);
        const original = await getOriginal(tx, userId, transactionId);
        const row = await getReimbursement(tx, userId, transactionId, id);
        if (!locked.has(row.balanceId)) throw new RetryBalanceLocks();
        await applyDeltas(tx, userId, locked, [[row.balanceId, -row.amount]]);
        const deletedAt = new Date();
        await tx
          .update(reimbursements)
          .set({ deletedAt, updatedAt: deletedAt })
          .where(
            and(
              owned(reimbursements, userId, id),
              activeReimbursement(userId, transactionId),
            ),
          );
        return expenseSummary(
          original,
          await totalForExpense(tx, userId, transactionId),
        );
      },
      "Failed to delete reimbursement",
    ),
});

export const reimbursementRepository = createReimbursementRepository({
  database: db,
  runDbOperation: dbOperation,
});
