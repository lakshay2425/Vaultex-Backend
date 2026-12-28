import { and, eq, sql } from "drizzle-orm";
import {
  users,
  balances,
  categories,
  suggestedTransactions,
  idempotencyKeys,
} from "../schema/postgres.js";
import { asPaiseNumber } from "../utilis/paise.js";
import { errorResult, SettingsRejected, owned } from "./settingsHelpers.js";

export const SUGGESTED_LIMIT = 6;
export const SUGGESTED_TYPE = "suggested_transaction";
export const limitError = () =>
  errorResult(
    409,
    "You have crossed the limit of six suggested transactions",
    "SUGGESTED_TRANSACTION_LIMIT_REACHED",
  );

export const countSuggested = async (tx, userId) => {
  const [{ count }] = await tx
    .select({ count: sql`count(*)::int` })
    .from(suggestedTransactions)
    .where(eq(suggestedTransactions.userId, userId));
  return count;
};

// Serialize only template operations / opt-in transaction creates for this user.
// NO KEY UPDATE is compatible with ordinary transaction user foreign-key checks.
// Always acquire this lock before a balance/category lock.
export async function lockSuggestedUser(tx, userId) {
  const [user] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for("no key update");
  if (!user) throw new SettingsRejected(errorResult(404, "User not found"));
}

export async function assertSuggestedLimit(tx, userId) {
  if ((await countSuggested(tx, userId)) >= SUGGESTED_LIMIT)
    throw new SettingsRejected(limitError());
}

export async function assertOwnedReferences(tx, userId, balanceId, categoryId) {
  const [balance] = await tx
    .select({ id: balances.id })
    .from(balances)
    .where(owned(balances, userId, balanceId))
    .for("key share");
  if (!balance)
    throw new SettingsRejected(errorResult(404, "Balance not found"));
  const [category] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(owned(categories, userId, categoryId))
    .for("key share");
  if (!category)
    throw new SettingsRejected(errorResult(404, "Category not found"));
}

export async function findRequestKey(tx, userId, type, key) {
  const [row] = await tx
    .select()
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.userId, userId),
        eq(idempotencyKeys.type, type),
        eq(idempotencyKeys.key, key),
      ),
    );
  return row;
}

export const suggestedView = (row) => ({
  _id: row.id,
  balanceId: row.balanceId,
  categoryId: row.categoryId,
  type: row.type,
  defaultAmount: asPaiseNumber(row.defaultAmount),
  description: row.description,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export async function insertSuggested(tx, input) {
  const [row] = await tx
    .insert(suggestedTransactions)
    .values({
      userId: input.userId,
      balanceId: input.balanceId,
      categoryId: input.categoryId,
      type: input.type,
      defaultAmount: BigInt(input.defaultAmount),
      description: input.description ?? null,
      ...(input.idempotencyKeyId
        ? { idempotencyKeyId: input.idempotencyKeyId }
        : {}),
    })
    .returning();
  return suggestedView(row);
}
