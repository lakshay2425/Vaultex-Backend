import {
  and,
  asc,
  desc,
  eq,
  lt,
  inArray,
  isNull,
  ilike,
  or,
  notExists,
  sql,
} from "drizzle-orm";
import { db } from "../config/postgres.js";
import {
  users,
  occasions,
  occasionEntries,
  transactions,
  categories,
  balances,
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
import { expenseSummary, reimbursedForTransaction } from "./reimbursementHelpers.js";
import { findRequestKey } from "./suggestedHelpers.js";
import {
  lockOwnedOccasions,
  insertOccasionEntries,
} from "./occasionHelpers.js";

const OCCASION_TYPE = "occasion";
const guarded = (database, runDbOperation, operation, message) =>
  runDbOperation(async () => {
    try {
      return await database.transaction(operation);
    } catch (error) {
      if (error instanceof SettingsRejected) return error.result;
      throw error;
    }
  }, message);

const page = (rows, limit, map = (value) => value) => {
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  return {
    items: items.map(map),
    hasMore,
    nextCursor: hasMore ? items.at(-1).id : null,
  };
};

const summary = (row, totals) => ({
  _id: row.id,
  occasionName: row.occasionName,
  happenedAt: row.happenedAt,
  description: row.description,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  transactionCount: asPaiseNumber(totals?.transactionCount ?? 0),
  totalExpensePaise: asPaiseNumber(totals?.totalExpensePaise ?? 0),
  totalIncomePaise: asPaiseNumber(totals?.totalIncomePaise ?? 0),
  totalReimbursedPaise: asPaiseNumber(totals?.totalReimbursedPaise ?? 0),
  netExpensePaise: asPaiseNumber(BigInt(totals?.totalExpensePaise ?? 0)-BigInt(totals?.totalReimbursedPaise ?? 0)),
});

async function summaries(database, userId, rows) {
  if (!rows.length) return [];
  // Aggregate all active linked transactions for each occasion on this page,
  // rather than summing only the detail page. Empty occasions default to zero.
  const totals = await database
    .select({
      occasionId: occasionEntries.occasionId,
      transactionCount: sql`count(${transactions.id})::text`,
      totalExpensePaise: sql`coalesce(sum(${transactions.amount}) filter (where ${transactions.type} = 'expense'), 0)::text`,
      totalIncomePaise: sql`coalesce(sum(${transactions.amount}) filter (where ${transactions.type} = 'income'), 0)::text`,
      totalReimbursedPaise: sql`coalesce(sum((${reimbursedForTransaction})::numeric) filter (where ${transactions.type} = 'expense'), 0)::text`,
    })
    .from(occasionEntries)
    .innerJoin(
      transactions,
      and(
        eq(transactions.id, occasionEntries.transactionId),
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt),
      ),
    )
    .where(
      and(
        eq(occasionEntries.userId, userId),
        inArray(
          occasionEntries.occasionId,
          rows.map((row) => row.id),
        ),
      ),
    )
    .groupBy(occasionEntries.occasionId);
  const byId = new Map(totals.map((row) => [row.occasionId, row]));
  return rows.map((row) => summary(row, byId.get(row.id)));
}

const transactionSelect = (database) =>
  database
    .select({
      txn: transactions,
      category: categories.label,
      balance: balances.label,
      idempotencyKey: idempotencyKeys.key,
      reimbursedPaise: reimbursedForTransaction,
    })
    .from(transactions)
    .innerJoin(
      categories,
      and(
        eq(categories.id, transactions.categoryId),
        eq(categories.userId, transactions.userId),
      ),
    )
    .innerJoin(
      balances,
      and(
        eq(balances.id, transactions.balanceId),
        eq(balances.userId, transactions.userId),
      ),
    )
    .innerJoin(
      idempotencyKeys,
      and(
        eq(idempotencyKeys.id, transactions.idempotencyKeyId),
        eq(idempotencyKeys.userId, transactions.userId),
      ),
    );

const transactionView = (row) => {
  const { id, idempotencyKeyId, idempotencyType, amount, ...rest } = row.txn;
  return {
    _id: id,
    ...rest,
    amount: asPaiseNumber(amount),
    ...expenseSummary(row.txn,row.reimbursedPaise),
    category: row.category,
    balance: row.balance,
    idempotencyKey: row.idempotencyKey,
  };
};

const membership = (userId, occasionId) =>
  and(
    eq(occasionEntries.userId, userId),
    eq(occasionEntries.occasionId, occasionId),
    eq(occasionEntries.transactionId, transactions.id),
  );

const visible = (userId, cursor) =>
  and(
    eq(transactions.userId, userId),
    isNull(transactions.deletedAt),
    cursor ? lt(transactions.id, cursor) : undefined,
  );

const escapeLike = (query) => query.replace(/[\\%_]/g, "\\$&");

function transactionPage(rows, limit) {
  const result = page(
    rows.map((row) => ({ ...row, id: row.txn.id })),
    limit,
    transactionView,
  );
  return {
    transactions: result.items,
    nextCursor: result.nextCursor,
    hasMore: result.hasMore,
  };
}

export const createOccasionRepository = ({ database, runDbOperation }) => ({
  listForUser: ({ userId, limit, cursor }) =>
    runDbOperation(async () => {
      const rows = await database
        .select()
        .from(occasions)
        .where(
          and(
            eq(occasions.userId, userId),
            cursor ? lt(occasions.id, cursor) : undefined,
          ),
        )
        .orderBy(desc(occasions.id))
        .limit(limit + 1);
      const result = page(rows, limit);
      return {
        occasions: await summaries(database, userId, result.items),
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
      };
    }, "Failed to list occasions"),

  detailForUser: ({ userId, id, limit, cursor }) =>
    runDbOperation(async () => {
      const [row] = await database
        .select()
        .from(occasions)
        .where(owned(occasions, userId, id));
      if (!row) return errorResult(404, "Occasion not found");
      const [occasion] = await summaries(database, userId, [row]);
      const transactionsPage = await transactionSelect(database)
        .innerJoin(occasionEntries, membership(userId, id))
        .where(visible(userId, cursor))
        .orderBy(desc(transactions.id))
        .limit(limit + 1);
      return { occasion, ...transactionPage(transactionsPage, limit) };
    }, "Failed to fetch occasion"),

  availableForUser: ({ userId, id, limit, cursor, query }) =>
    runDbOperation(async () => {
      const [row] = await database
        .select({ id: occasions.id })
        .from(occasions)
        .where(owned(occasions, userId, id));
      if (!row) return errorResult(404, "Occasion not found");
      const pattern = query ? "%" + escapeLike(query) + "%" : undefined;
      const rows = await transactionSelect(database)
        .where(
          and(
            visible(userId, cursor),
            notExists(
              database
                .select({ id: occasionEntries.id })
                .from(occasionEntries)
                .where(membership(userId, id)),
            ),
            pattern
              ? or(
                  ilike(transactions.description, pattern),
                  ilike(categories.label, pattern),
                  ilike(balances.label, pattern),
                )
              : undefined,
          ),
        )
        .orderBy(desc(transactions.id))
        .limit(limit + 1);
      return transactionPage(rows, limit);
    }, "Failed to fetch available transactions"),

  createForUser: ({
    userId,
    idempotencyKey,
    occasionName,
    happenedAt,
    description,
  }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
        if (!user) return errorResult(404, "User not found");
        const hash = hashPayload([
          occasionName,
          happenedAt.toISOString(),
          description ?? null,
        ]);
        const [key] = await tx
          .insert(idempotencyKeys)
          .values({
            userId,
            type: OCCASION_TYPE,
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
            OCCASION_TYPE,
            idempotencyKey,
          );
          if (!existing || existing.hash !== hash)
            return errorResult(
              409,
              "Idempotency key reused with different input",
            );
          const [row] = await tx
            .select()
            .from(occasions)
            .where(
              and(
                eq(occasions.userId, userId),
                eq(occasions.idempotencyKeyId, existing.id),
              ),
            );
          if (!row)
            return errorResult(
              409,
              "Occasion previously created with this key no longer exists",
            );
          const [occasion] = await summaries(tx, userId, [row]);
          return { occasion, replay: true };
        }
        const [row] = await tx
          .insert(occasions)
          .values({
            userId,
            occasionName,
            happenedAt,
            description: description ?? null,
            idempotencyKeyId: key.id,
          })
          .returning();
        return { occasion: summary(row), replay: false };
      },
      "Failed to create occasion",
    ),

  updateForUser: ({ userId, id, ...changes }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        await lockOwnedOccasions(tx, userId, [id]);
        const [row] = await tx
          .update(occasions)
          .set({ ...changes, updatedAt: new Date() })
          .where(owned(occasions, userId, id))
          .returning();
        const [occasion] = await summaries(tx, userId, [row]);
        return { occasion };
      },
      "Failed to update occasion",
    ),

  deleteForUser: ({ userId, id }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        await lockOwnedOccasions(tx, userId, [id]);
        await tx
          .delete(occasionEntries)
          .where(
            and(
              eq(occasionEntries.userId, userId),
              eq(occasionEntries.occasionId, id),
            ),
          );
        await tx.delete(occasions).where(owned(occasions, userId, id));
        return { deleted: true };
      },
      "Failed to delete occasion",
    ),

  addEntries: ({ userId, id, transactionIds }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        await lockOwnedOccasions(tx, userId, [id]);
        // Share locks conflict with ordinary ledger updates/deletion, so the
        // complete batch references active owned transactions at commit.
        const rows = await tx
          .select({ id: transactions.id })
          .from(transactions)
          .where(
            and(
              eq(transactions.userId, userId),
              isNull(transactions.deletedAt),
              inArray(transactions.id, transactionIds),
            ),
          )
          .orderBy(asc(transactions.id))
          .for("share");
        if (rows.length !== transactionIds.length)
          return errorResult(404, "One or more transactions not found");
        const addedCount = await insertOccasionEntries(
          tx,
          rows.map((row) => ({
            userId,
            occasionId: id,
            transactionId: row.id,
          })),
        );
        return { addedCount, alreadyLinkedCount: rows.length - addedCount };
      },
      "Failed to add occasion entries",
    ),

  removeEntry: ({ userId, id, transactionId }) =>
    guarded(
      database,
      runDbOperation,
      async (tx) => {
        await lockOwnedOccasions(tx, userId, [id]);
        const [transaction] = await tx
          .select({ id: transactions.id })
          .from(transactions)
          .where(owned(transactions, userId, transactionId));
        if (!transaction) return errorResult(404, "Transaction not found");
        // Removing an already unlinked owned transaction is idempotent; even
        // a soft-deleted transaction may still have a historical membership.
        await tx
          .delete(occasionEntries)
          .where(
            and(
              eq(occasionEntries.userId, userId),
              eq(occasionEntries.occasionId, id),
              eq(occasionEntries.transactionId, transactionId),
            ),
          );
        return { deleted: true };
      },
      "Failed to remove occasion entry",
    ),
});

export const occasionRepository = createOccasionRepository({
  database: db,
  runDbOperation: dbOperation,
});
