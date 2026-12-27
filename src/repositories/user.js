import { eq } from "drizzle-orm";
import { db } from "../config/postgres.js";
import { users, balances, labBalances } from "../schema/postgres.js";
import { dbOperation } from "../utilis/advanceFunctions.js";

const serialize = ({ id, ...r }) => ({ _id: id, ...r });

export const createUserRepository = ({ database, runDbOperation }) => ({
  findById: (id) =>
    runDbOperation(async () => {
      const [u] = await database.select().from(users).where(eq(users.id, id));
      return u ? serialize(u) : null;
    }, "Failed to find user from database"),
  
  create: (payload) =>
    runDbOperation(
      () =>
        database.transaction(async (tx) => {
          const [u] = await tx
            .insert(users)
            .values({
              id: payload._id,
              name: payload.name,
              role: payload.role,
              plan: payload.plan,
            })
            .onConflictDoNothing()
            .returning();
          if (!u) return null;
          await tx
            .insert(balances)
            .values({ userId: u.id, key: "online", label: "Online" });
          await tx
            .insert(labBalances)
            .values({ userId: u.id })
            .onConflictDoNothing();
          return serialize(u);
        }),
      "Failed to create user profile",
    ),
});

export const userRepository = createUserRepository({
  database: db,
  runDbOperation: dbOperation,
});
