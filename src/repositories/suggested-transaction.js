import { and, eq, asc, isNull } from "drizzle-orm";
import { db } from "../config/postgres.js";
import {
  suggestedTransactions,
  transactions,
  idempotencyKeys,
} from "../schema/postgres.js";
import { dbOperation } from "../utilis/advanceFunctions.js";
import { asPaiseNumber } from "../utilis/paise.js";
import {
  errorResult,
  hashPayload,
  owned,
  SettingsRejected,
} from "./settingsHelpers.js";
import {
  countSuggested,
  lockSuggestedUser,
  assertSuggestedLimit,
  assertOwnedReferences,
  findRequestKey,
  suggestedView,
  insertSuggested,
  SUGGESTED_TYPE,
  SUGGESTED_LIMIT,
} from "./suggestedHelpers.js";

const guarded = (database, runDbOperation, operation, message) =>
  runDbOperation(async () => {
    try {
      return await database.transaction(operation);
    } catch (error) {
      if (error instanceof SettingsRejected) return error.result;
      throw error;
    }
  }, message);

export const createSuggestedTransactionRepository = ({
  database,
  runDbOperation,
}) => ({
  findForUser: (userId) =>
    runDbOperation(
      async () =>
        (
          await database
            .select()
            .from(suggestedTransactions)
            .where(eq(suggestedTransactions.userId, userId))
            .orderBy(
              asc(suggestedTransactions.createdAt),
              asc(suggestedTransactions.id),
            )
        ).map(suggestedView),
      "Failed to fetch suggested transactions",
    ),

  // Fast middleware check only: a request with an existing key must reach the
  // transactional replay/mismatch check even if the user is now at capacity.
  canCreate: ({ userId, type, key }) =>
    runDbOperation(async () => {
      if ((await countSuggested(database, userId)) < SUGGESTED_LIMIT)
        return true;
      return Boolean(await findRequestKey(database, userId, type, key));
    }, "Failed to check suggested transaction limit"),

  createForUser: ({ userId, idempotencyKey, ...input }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        await lockSuggestedUser(tx, userId);
        const hash = hashPayload(
          input.transactionId
            ? ["transaction", input.transactionId]
            : [
                input.balanceId,
                input.categoryId,
                input.type,
                input.defaultAmount,
                input.description ?? null,
              ],
        );
        const existing = await findRequestKey(
          tx,
          userId,
          SUGGESTED_TYPE,
          idempotencyKey,
        );
        if (existing) {
          if (existing.hash !== hash)
            return errorResult(
              409,
              "Idempotency key reused with different input",
            );
          const [row] = await tx
            .select()
            .from(suggestedTransactions)
            .where(
              and(
                eq(suggestedTransactions.userId, userId),
                eq(suggestedTransactions.idempotencyKeyId, existing.id),
              ),
            );
          return row
            ? { suggestedTransaction: suggestedView(row), replay: true }
            : errorResult(
                409,
                "Suggested transaction previously created with this key no longer exists",
              );
        }
        // Source transaction is an owned, active snapshot only; not a live link.
        let fields = input;
        if (input.transactionId) {
          const [source] = await tx
            .select()
            .from(transactions)
            .where(
              and(
                owned(transactions, userId, input.transactionId),
                isNull(transactions.deletedAt),
              ),
            );
          if (!source) return errorResult(404, "Transaction not found");
          fields = {
            balanceId: source.balanceId,
            categoryId: source.categoryId,
            type: source.type,
            defaultAmount: asPaiseNumber(source.amount),
            description: source.description,
          };
        }
        await assertOwnedReferences(
          tx,
          userId,
          fields.balanceId,
          fields.categoryId,
        );
        if (input.transactionId) {
          // The locked balance prevents ordinary edits/deletion while the active
          // source is re-read. Copy its committed values, not a stale snapshot.
          const [source] = await tx
            .select()
            .from(transactions)
            .where(
              and(
                owned(transactions, userId, input.transactionId),
                isNull(transactions.deletedAt),
              ),
            );
          if (!source) return errorResult(404, "Transaction not found");
          fields = {
            balanceId: source.balanceId,
            categoryId: source.categoryId,
            type: source.type,
            defaultAmount: asPaiseNumber(source.amount),
            description: source.description,
          };
          await assertOwnedReferences(
            tx,
            userId,
            fields.balanceId,
            fields.categoryId,
          );
        }
        await assertSuggestedLimit(tx, userId);
        const [key] = await tx
          .insert(idempotencyKeys)
          .values({
            userId,
            type: SUGGESTED_TYPE,
            key: idempotencyKey,
            hash,
          })
          .returning({ id: idempotencyKeys.id });
        return {
          suggestedTransaction: await insertSuggested(tx, {
            userId,
            ...fields,
            idempotencyKeyId: key.id,
          }),
          replay: false,
        };
      },
      "Failed to create suggested transaction",
    ),

  updateForUser: ({ userId, id, ...changes }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        await lockSuggestedUser(tx, userId);
        const [old] = await tx
          .select()
          .from(suggestedTransactions)
          .where(owned(suggestedTransactions, userId, id));
        if (!old) return errorResult(404, "Suggested transaction not found");
        await assertOwnedReferences(
          tx,
          userId,
          changes.balanceId ?? old.balanceId,
          changes.categoryId ?? old.categoryId,
        );
        const [row] = await tx
          .update(suggestedTransactions)
          .set({
            ...changes,
            ...(changes.defaultAmount !== undefined
              ? { defaultAmount: BigInt(changes.defaultAmount) }
              : {}),
            updatedAt: new Date(),
          })
          .where(owned(suggestedTransactions, userId, id))
          .returning();
        return { suggestedTransaction: suggestedView(row) };
      },
      "Failed to update suggested transaction",
    ),

  deleteForUser: ({ userId, id }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        await lockSuggestedUser(tx, userId);
        const [row] = await tx
          .delete(suggestedTransactions)
          .where(owned(suggestedTransactions, userId, id))
          .returning({ id: suggestedTransactions.id });
        return row
          ? { deleted: true }
          : errorResult(404, "Suggested transaction not found");
      },
      "Failed to delete suggested transaction",
    ),
});

export const suggestedTransactionRepository =
  createSuggestedTransactionRepository({
    database: db,
    runDbOperation: dbOperation,
  });
