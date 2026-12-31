import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../config/postgres.js";
import {
  balances,
  idempotencyKeys,
  transfers,
  users,
} from "../schema/postgres.js";
import { dbOperation } from "../utilis/advanceFunctions.js";
import { asPaiseNumber } from "../utilis/paise.js";
import {
  encodeTransferCursor,
  TRANSFER_PAGE_SIZE,
} from "../utilis/transferPagination.js";
import {
  errorResult,
  hashPayload,
  owned,
  SettingsRejected,
} from "./settingsHelpers.js";
import { findRequestKey } from "./suggestedHelpers.js";

const TYPE = "transfer";
const MAX_SAFE_BALANCE = BigInt(Number.MAX_SAFE_INTEGER);

const reject = (status, message, code) => {
  throw new SettingsRejected(errorResult(status, message, code));
};

const source = alias(balances, "source_balance");
const destination = alias(balances, "destination_balance");
const reversal = alias(transfers, "reversal");

const selectRows = (database) =>
  database
    .select({
      transfer: transfers,
      sourceBalance: source.label,
      destinationBalance: destination.label,
      reversedByTransferId: reversal.id,
      // Preserve database microseconds for a reliable cursor boundary.
      cursorDate: sql`to_char(${transfers.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(transfers)
    .innerJoin(
      source,
      and(
        eq(source.userId, transfers.userId),
        eq(source.id, transfers.sourceBalanceId),
      ),
    )
    .innerJoin(
      destination,
      and(
        eq(destination.userId, transfers.userId),
        eq(destination.id, transfers.destinationBalanceId),
      ),
    )
    .leftJoin(
      reversal,
      and(
        eq(reversal.userId, transfers.userId),
        eq(reversal.reversalOfTransferId, transfers.id),
      ),
    );

const view = ({
  transfer,
  sourceBalance,
  destinationBalance,
  reversedByTransferId,
}) => ({
  _id: transfer.id,
  sourceBalanceId: transfer.sourceBalanceId,
  destinationBalanceId: transfer.destinationBalanceId,
  sourceBalance,
  destinationBalance,
  amount: asPaiseNumber(transfer.amount),
  createdAt: transfer.createdAt,
  updatedAt: transfer.updatedAt,
  reversalOfTransferId: transfer.reversalOfTransferId,
  reversedByTransferId,
});

async function replayForKey(tx, userId, key, hash) {
  const prior = await findRequestKey(tx, userId, TYPE, key);
  if (!prior || prior.hash !== hash)
    reject(
      409,
      "Idempotency key reused with different input",
      "IDEMPOTENCY_PAYLOAD_MISMATCH",
    );
  const [row] = await selectRows(tx).where(
    and(eq(transfers.userId, userId), eq(transfers.idempotencyKeyId, prior.id)),
  );
  if (!row)
    throw new Error(
      "Committed transfer idempotency key is missing its ledger entry",
    );
  return { transfer: view(row), replay: true };
}

// Claim before locking balances: distinct balance pairs can race on a key.
// Conflict waits for the winner's transaction, then the next READ COMMITTED
// statement reads its committed payload and transfer. An unsuccessful create
// throws, so neither the idempotency claim nor any balance update commits.
async function claimKey(tx, userId, key, hash) {
  const [user] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) reject(404, "User not found");
  const [claimed] = await tx
    .insert(idempotencyKeys)
    .values({ userId, key, type: TYPE, hash })
    .onConflictDoNothing({
      target: [
        idempotencyKeys.userId,
        idempotencyKeys.type,
        idempotencyKeys.key,
      ],
    })
    .returning({ id: idempotencyKeys.id });
  return claimed?.id;
}

async function lockBalances(tx, userId, sourceBalanceId, destinationBalanceId) {
  if (sourceBalanceId === destinationBalanceId)
    reject(400, "Source and destination balances must be different");
  // Same ascending PostgreSQL UUID order used by reimbursement writes.
  // Balance deletion and ordinary ledger writes acquire these same row locks.
  const ids = [sourceBalanceId, destinationBalanceId].sort();
  const rows = await tx
    .select()
    .from(balances)
    .where(and(eq(balances.userId, userId), inArray(balances.id, ids)))
    .orderBy(asc(balances.id))
    .for("update");
  if (rows.length !== 2) reject(404, "Balance not found");
  return new Map(rows.map((row) => [row.id, row]));
}

async function movement(
  tx,
  {
    userId,
    sourceBalanceId,
    destinationBalanceId,
    amount,
    keyId,
    reversalOfTransferId = null,
  },
) {
  const locked = await lockBalances(
    tx,
    userId,
    sourceBalanceId,
    destinationBalanceId,
  );
  if (reversalOfTransferId) {
    // Both reversal attempts use exactly these same locks, even with different
    // keys. Check under the locks before applying any delta.
    const [alreadyReversed] = await tx
      .select({ id: transfers.id })
      .from(transfers)
      .where(
        and(
          eq(transfers.userId, userId),
          eq(transfers.reversalOfTransferId, reversalOfTransferId),
        ),
      );
    if (alreadyReversed)
      reject(
        409,
        "Transfer has already been reversed",
        "TRANSFER_ALREADY_REVERSED",
      );
  }
  const exact = BigInt(amount);
  if (locked.get(sourceBalanceId).balance < exact)
    reject(
      409,
      "Insufficient balance to transfer funds",
      "INSUFFICIENT_BALANCE",
    );
  if (locked.get(destinationBalanceId).balance + exact > MAX_SAFE_BALANCE)
    reject(
      409,
      "Destination balance exceeds safe paise range",
      "BALANCE_LIMIT_EXCEEDED",
    );
  await tx
    .update(balances)
    .set({ balance: sql`${balances.balance} - ${exact.toString()}::bigint` })
    .where(owned(balances, userId, sourceBalanceId));
  await tx
    .update(balances)
    .set({ balance: sql`${balances.balance} + ${exact.toString()}::bigint` })
    .where(owned(balances, userId, destinationBalanceId));
  const [created] = await tx
    .insert(transfers)
    .values({
      userId,
      sourceBalanceId,
      destinationBalanceId,
      amount: exact,
      idempotencyKeyId: keyId,
      reversalOfTransferId,
    })
    .returning();
  return {
    transfer: view({
      transfer: created,
      sourceBalance: locked.get(sourceBalanceId).label,
      destinationBalance: locked.get(destinationBalanceId).label,
      reversedByTransferId: null,
    }),
    replay: false,
  };
}

function guarded(database, runDbOperation, operation) {
  return runDbOperation(async () => {
    try {
      return await database.transaction(operation);
    } catch (error) {
      if (error instanceof SettingsRejected) return error.result;
      throw error;
    }
  }, "Failed to record transfer");
}

export const createTransferRepository = ({ database, runDbOperation }) => ({
  create: ({
    userId,
    sourceBalanceId,
    destinationBalanceId,
    amount,
    idempotencyKey,
  }) =>
    guarded(database, runDbOperation, async (tx) => {
      const hash = hashPayload([
        "create",
        sourceBalanceId,
        destinationBalanceId,
        amount,
      ]);
      const keyId = await claimKey(tx, userId, idempotencyKey, hash);
      if (!keyId) return replayForKey(tx, userId, idempotencyKey, hash);
      return movement(tx, {
        userId,
        sourceBalanceId,
        destinationBalanceId,
        amount,
        keyId,
      });
    }),

  reverse: ({ userId, transferId, idempotencyKey }) =>
    guarded(database, runDbOperation, async (tx) => {
      // The original entry is immutable. No client-supplied reversal amount
      // or balance IDs are accepted; the original ID uniquely defines intent.
      const hash = hashPayload(["reverse", transferId]);
      const keyId = await claimKey(tx, userId, idempotencyKey, hash);
      if (!keyId) return replayForKey(tx, userId, idempotencyKey, hash);
      const [original] = await tx
        .select()
        .from(transfers)
        .where(owned(transfers, userId, transferId));
      if (!original) reject(404, "Transfer not found");
      if (original.reversalOfTransferId)
        reject(
          409,
          "A reversal cannot itself be reversed",
          "TRANSFER_IS_REVERSAL",
        );
      return movement(tx, {
        userId,
        sourceBalanceId: original.destinationBalanceId,
        destinationBalanceId: original.sourceBalanceId,
        amount: original.amount,
        keyId,
        reversalOfTransferId: original.id,
      });
    }),

  findPageForUser: (input) =>
    runDbOperation(async () => {
      const { userId, balanceId, boundary } = input;
      if (balanceId) {
        const [balance] = await database
          .select({ id: balances.id })
          .from(balances)
          .where(owned(balances, userId, balanceId));
        if (!balance) return errorResult(404, "Balance not found");
      }
      const rows = await selectRows(database)
        .where(
          and(
            eq(transfers.userId, userId),
            balanceId
              ? or(
                  eq(transfers.sourceBalanceId, balanceId),
                  eq(transfers.destinationBalanceId, balanceId),
                )
              : undefined,
            boundary
              ? sql`(${transfers.createdAt}, ${transfers.id}) < (${boundary.date}::timestamptz, ${boundary.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(
          sql`${transfers.createdAt} DESC NULLS LAST`,
          sql`${transfers.id} DESC NULLS LAST`,
        )
        .limit(TRANSFER_PAGE_SIZE + 1);
      const hasMore = rows.length > TRANSFER_PAGE_SIZE;
      const items = rows.slice(0, TRANSFER_PAGE_SIZE);
      const last = items.at(-1);
      return {
        transfers: items.map(view),
        hasMore,
        nextCursor: hasMore
          ? encodeTransferCursor(last.cursorDate, last.transfer.id, input)
          : null,
      };
    }, "Failed to list transfers"),
});

export const transferRepository = createTransferRepository({
  database: db,
  runDbOperation: dbOperation,
});
