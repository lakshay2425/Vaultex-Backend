import { and, eq, isNull, sql } from "drizzle-orm";
import { reimbursements, transactions } from "../schema/postgres.js";
import { asPaiseNumber } from "../utilis/paise.js";

export const activeReimbursement = (userId, transactionId) =>
  and(
    eq(reimbursements.userId, userId),
    eq(reimbursements.transactionId, transactionId),
    isNull(reimbursements.deletedAt),
  );

export async function totalForExpense(database, userId, transactionId) {
  const [{ total }] = await database
    .select({
      total: sql`coalesce(sum(${reimbursements.amount}), 0)::text`,
    })
    .from(reimbursements)
    .where(activeReimbursement(userId, transactionId));
  return BigInt(total);
}

// Single SQL statement for each transaction page, not one database round trip
// per transaction. The owner/transaction/deleted index serves this subquery.
export const reimbursedForTransaction = sql`(
  select coalesce(sum(${reimbursements.amount}), 0)::text
  from ${reimbursements}
  where ${reimbursements.userId} = ${transactions.userId}
    and ${reimbursements.transactionId} = ${transactions.id}
    and ${reimbursements.deletedAt} is null
)`;

export function expenseSummary(transaction, total) {
  const gross =
    transaction.type === "expense" ? BigInt(transaction.amount) : 0n;
  const reimbursed = transaction.type === "expense" ? BigInt(total ?? 0) : 0n;
  return {
    grossExpensePaise: asPaiseNumber(gross),
    totalReimbursedPaise: asPaiseNumber(reimbursed),
    netExpensePaise: asPaiseNumber(gross - reimbursed),
  };
}
