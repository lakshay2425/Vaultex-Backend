import { and, asc, eq } from "drizzle-orm";
import { db } from "../config/postgres.js";
import {
  categories,
  users,
  transactions,
  suggestedTransactions,
  idempotencyKeys,
} from "../schema/postgres.js";
import { dbOperation } from "../utilis/advanceFunctions.js";
import { normalizeCategory } from "../utilis/category.js";
import {
  owned,
  hashPayload,
  sqlState,
  errorResult,
  SettingsRejected,
} from "./settingsHelpers.js";

const categoryView = ({ id, userId, key, label, isInitialAmount }) => ({
  id,
  userId,
  key,
  label,
  isInitialAmount,
});

export const createCategoryRepository = ({ database, runDbOperation }) => ({
  findForUser: (userId) =>
    runDbOperation(async () => {
      const rows = await database
        .select()
        .from(categories)
        .where(eq(categories.userId, userId))
        .orderBy(asc(categories.key));
      return rows.map(categoryView);
    }, "Failed to fetch categories"),

  createForUser: ({ userId, label: input, idempotencyKey }) =>
    runDbOperation(async () => {
      try {
        return await database.transaction(async (tx) => {
          const [user] = await tx
            .select({ id: users.id })
            .from(users)
            .where(eq(users.id, userId))
            .for("no key update");
          if (!user) return errorResult(404, "User not found");
          const { key, label } = normalizeCategory(input);
          const hash = hashPayload([key, label]);
          const [keyRow] = await tx
            .insert(idempotencyKeys)
            .values({ userId, key: idempotencyKey, type: "category", hash })
            .onConflictDoNothing({
              target: [
                idempotencyKeys.userId,
                idempotencyKeys.type,
                idempotencyKeys.key,
              ],
            })
            .returning();
          if (!keyRow) {
            const [existing] = await tx
              .select()
              .from(idempotencyKeys)
              .where(
                and(
                  eq(idempotencyKeys.userId, userId),
                  eq(idempotencyKeys.type, "category"),
                  eq(idempotencyKeys.key, idempotencyKey),
                ),
              );
            if (!existing || existing.hash !== hash)
              return errorResult(
                409,
                "Idempotency key reused with different input",
              );
            const [row] = await tx
              .select()
              .from(categories)
              .where(
                and(
                  eq(categories.userId, userId),
                  eq(categories.idempotencyKeyId, existing.id),
                ),
              );
            if (!row)
              return errorResult(
                409,
                "Category previously created with this key no longer exists",
              );
            return { category: categoryView(row), replay: true };
          }
          const [row] = await tx
            .insert(categories)
            .values({ userId, key, label, idempotencyKeyId: keyRow.id })
            .onConflictDoNothing({
              target: [categories.userId, categories.key],
            })
            .returning();
          if (!row)
            throw new SettingsRejected(
              errorResult(
                409,
                "A category with this label already exists",
                "CATEGORY_ALREADY_EXISTS",
              ),
            );
          return { category: categoryView(row), replay: false };
        });
      } catch (error) {
        if (error instanceof SettingsRejected) return error.result;
        throw error;
      }
    }, "Failed to create category"),

  renameForUser: ({ userId, id, label: input }) =>
    runDbOperation(async () => {
      try {
        const { key, label } = normalizeCategory(input);
        const [row] = await database
          .update(categories)
          .set({ key, label })
          .where(owned(categories, userId, id))
          .returning();
        return row
          ? { category: categoryView(row) }
          : errorResult(404, "Category not found");
      } catch (error) {
        if (sqlState(error, "23505"))
          return errorResult(
            409,
            "A category with this label already exists",
            "CATEGORY_ALREADY_EXISTS",
          );
        throw error;
      }
    }, "Failed to rename category"),

  deleteForUser: ({ userId, id }) =>
    runDbOperation(async () => {
      try {
        return await database.transaction(async (tx) => {
          const [row] = await tx
            .select({ id: categories.id })
            .from(categories)
            .where(owned(categories, userId, id))
            .for("update");
          if (!row) return errorResult(404, "Category not found");
          const [linked] = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                eq(transactions.userId, userId),
                eq(transactions.categoryId, id),
              ),
            )
            .limit(1);
          if (linked)
            return errorResult(
              409,
              "Cannot delete a category with associated transactions",
              "CATEGORY_HAS_TRANSACTIONS",
            );
          const [suggested] = await tx
            .select({ id: suggestedTransactions.id })
            .from(suggestedTransactions)
            .where(
              and(
                eq(suggestedTransactions.userId, userId),
                eq(suggestedTransactions.categoryId, id),
              ),
            )
            .limit(1);
          if (suggested)
            return errorResult(
              409,
              "Cannot delete a category with associated suggested transactions",
              "CATEGORY_HAS_REFERENCES",
            );
          await tx.delete(categories).where(owned(categories, userId, id));
          return { deleted: true };
        });
      } catch (error) {
        if (sqlState(error, "23503"))
          return errorResult(
            409,
            "Cannot delete a category with associated records",
            "CATEGORY_HAS_REFERENCES",
          );
        throw error;
      }
    }, "Failed to delete category"),
});

export const categoryRepository = createCategoryRepository({
  database: db,
  runDbOperation: dbOperation,
});
