import { and, asc, eq, or, sql } from "drizzle-orm";
import { db } from "../config/postgres.js";
import {
  balances,
  users,
  transactions,
  idempotencyKeys,
  suggestedTransactions,
  reimbursements,
  transfers,

} from "../schema/postgres.js";
import { dbOperation } from "../utilis/advanceFunctions.js";
import { asPaiseNumber } from "../utilis/paise.js";

import {
  owned,
  getInitialCategory,
  hashPayload,
  sqlState,
  errorResult,
} from "./settingsHelpers.js";

const toBalanceView = ({ id, userId, key, label, balance }) => ({
  id,
  userId,
  key,
  label,
  balance: asPaiseNumber(balance),
});

export const createBalanceRepository = ({ database, runDbOperation }) => ({
  findById: (balanceId, userId) =>
    runDbOperation(async () => {
      const [row] = await database
        .select({ id: balances.id })
        .from(balances)
        .where(and(eq(balances.id, balanceId), eq(balances.userId, userId)));
      return row ?? null;
    }, "Failed to fetch balance"),

  findForUser: (userId) =>
    runDbOperation(async () => {
      const rows = await database
        .select()
        .from(balances)
        .where(eq(balances.userId, userId))
        .orderBy(asc(balances.key));
      return rows.map(toBalanceView);
    }, "Failed to fetch balances"),

  createForUser: ({ userId, label, initialAmount = 0 }) =>
    runDbOperation(
      () =>
        database.transaction(async (tx) => {
          const [user] = await tx
            .select({ id: users.id, plan: users.plan })
            .from(users)
            .where(eq(users.id, userId))
            .for("no key update");
          if (!user)
            return {
              errorType: 404,
              message: "User not found",
            };

          if (!user.plan || user.plan === "free") {
            const [{ count }] = await tx
              .select({ count: sql`count(*)::int` })
              .from(balances)
              .where(eq(balances.userId, userId));
            if (count >= 3)
              return {
                errorType: 409,
                errorCode: "PERSONAL_BALANCE_LIMIT_REACHED",
                message: "Free plans can have up to three personal balances",
              };
          }

          const key = label.trim().toLowerCase();
          const [created] = await tx
            .insert(balances)
            .values({ userId, key, label: label.trim() })
            .onConflictDoNothing()
            .returning();
          if (!created)
            return {
              errorType: 409,
              errorCode: "BALANCE_ALREADY_EXISTS",
              message: "A balance with this label already exists",
            };

          if (initialAmount > 0) {
            const requestKey = `initial-balance:${created.id}`;
            const categoryId = await getInitialCategory(tx, userId, requestKey);
            const date = new Date();
            const hash = hashPayload([
              created.id,
              initialAmount,
              "income",
              date.toISOString(),
              ["categoryId", categoryId],
              null,
            ]);
            const [keyRow] = await tx
              .insert(idempotencyKeys)
              .values({
                userId,
                key: requestKey,
                type: "transaction",
                hash,
              })
              .returning({ id: idempotencyKeys.id });
            await tx.insert(transactions).values({
              userId,
              balanceId: created.id,
              categoryId,
              idempotencyKeyId: keyRow.id,
              amount: BigInt(initialAmount),
              type: "income",
              date,
            });
            const [funded] = await tx
              .update(balances)
              .set({ balance: BigInt(initialAmount) })
              .where(owned(balances, userId, created.id))
              .returning();
            return { balance: toBalanceView(funded) };
          }
          return { balance: toBalanceView(created) };
        }),
      "Failed to create balance",
    ),

  renameForUser: ({ userId, id, label }) =>
    runDbOperation(async () => {
      try {
        const [row] = await database
          .update(balances)
          .set({ key: label.trim().toLowerCase(), label: label.trim() })
          .where(owned(balances, userId, id))
          .returning();
        return row
          ? { balance: toBalanceView(row) }
          : errorResult(404, "Balance not found");
      } catch (error) {
        if (sqlState(error, "23505"))
          return errorResult(
            409,
            "A balance with this label already exists",
            "BALANCE_ALREADY_EXISTS",
          );
        throw error;
      }
    }, "Failed to rename balance"),

  deleteForUser: ({ userId, id }) =>
    runDbOperation(async () => {
      try {
        return await database.transaction(async (tx) => {
          const [row] = await tx
            .select({ id: balances.id })
            .from(balances)
            .where(owned(balances, userId, id))
            .for("update");
          if (!row) return errorResult(404, "Balance not found");
          const [transfer] = await tx.select({ id: transfers.id })
            .from(transfers).where(and(
              eq(transfers.userId, userId),
              or(eq(transfers.sourceBalanceId, id), eq(transfers.destinationBalanceId, id)),
            )).limit(1);
          if (transfer)
            return errorResult(409, "Cannot delete a balance with associated transfers", "BALANCE_HAS_TRANSFERS");
          const [linked] = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                eq(transactions.userId, userId),
                eq(transactions.balanceId, id),
              ),
            )
            .limit(1);
          if (linked)
            return errorResult(
              409,
              "Cannot delete a balance with associated transactions",
              "BALANCE_HAS_TRANSACTIONS",
            );
          const [suggested] = await tx
            .select({ id: suggestedTransactions.id })
            .from(suggestedTransactions)
            .where(
              and(
                eq(suggestedTransactions.userId, userId),
                eq(suggestedTransactions.balanceId, id),
              ),
            )
            .limit(1);
          if (suggested)
            return errorResult(
              409,
              "Cannot delete a balance with associated suggested transactions",
              "BALANCE_HAS_REFERENCES",
            );
          const [reimbursement] = await tx.select({id:reimbursements.id}).from(reimbursements)
            .where(and(eq(reimbursements.userId,userId),eq(reimbursements.balanceId,id))).limit(1);
          if (reimbursement)
            return errorResult(409,"Cannot delete a balance with associated reimbursements","BALANCE_HAS_REFERENCES");
          await tx.delete(balances).where(owned(balances, userId, id));
          return { deleted: true };
        });
      } catch (error) {
        if (sqlState(error, "23503"))
          return errorResult(
            409,
            "Cannot delete a balance with associated records",
            "BALANCE_HAS_REFERENCES",
          );
        throw error;
      }
    }, "Failed to delete balance"),
});

export const balanceRepository = createBalanceRepository({
  database: db,
  runDbOperation: dbOperation,
});
