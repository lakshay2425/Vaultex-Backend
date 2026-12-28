import { and, asc, eq, inArray } from "drizzle-orm";
import { occasions, occasionEntries } from "../schema/postgres.js";
import { errorResult, SettingsRejected } from "./settingsHelpers.js";

// All membership writers lock the affected occasion(s) first. This makes
// deleting the group and its entries atomic, and sorts multi-occasion locks
// to avoid deadlocks across concurrent creates.
export async function lockOwnedOccasions(tx, userId, ids) {
  if (!ids.length) return [];
  const normalized = [...new Set(ids)].sort();
  const rows = await tx
    .select({ id: occasions.id })
    .from(occasions)
    .where(and(eq(occasions.userId, userId), inArray(occasions.id, normalized)))
    .orderBy(asc(occasions.id))
    .for("update");
  if (rows.length !== normalized.length)
    throw new SettingsRejected(errorResult(404, "Occasion not found"));
  return rows.map((row) => row.id);
}

export async function insertOccasionEntries(tx, values) {
  if (!values.length) return 0;
  const rows = await tx
    .insert(occasionEntries)
    .values(values)
    .onConflictDoNothing({
      target: [occasionEntries.occasionId, occasionEntries.transactionId],
    })
    .returning({ id: occasionEntries.id });
  return rows.length;
}
