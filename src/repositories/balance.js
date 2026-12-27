import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "../config/postgres.js";
import { balances, users } from "../schema/postgres.js";
import { dbOperation } from "../utilis/advanceFunctions.js";
import { asPaiseNumber } from "../utilis/paise.js";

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

  createForUser: ({ userId, label }) =>
    runDbOperation(
      () =>
        database.transaction(async (tx) => {
          const [user] = await tx
            .select({ id: users.id, plan: users.plan })
            .from(users)
            .where(eq(users.id, userId))
            .for("update");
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

          return { balance: toBalanceView(created) };
        }),
      "Failed to create balance",
    ),
});

export const balanceRepository = createBalanceRepository({
  database: db,
  runDbOperation: dbOperation,
});
