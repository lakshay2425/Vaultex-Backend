import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { categories, idempotencyKeys } from "../schema/postgres.js";

export const hashPayload = (payload) =>
  createHash("sha256").update(JSON.stringify(payload)).digest("hex");

export const owned = (table, userId, id) =>
  and(eq(table.userId, userId), eq(table.id, id));

export const errorResult = (errorType, message, errorCode) => ({
  errorType,
  message,
  ...(errorCode ? { errorCode } : {}),
});

export const sqlState = (error, code) =>
  error?.code === code || error?.cause?.code === code;

export class SettingsRejected extends Error {
  constructor(result) {
    super(result.message);
    this.result = result;
  }
}

// Only balance creation calls this while holding a NO KEY UPDATE lock on the
// user. The marker on the category survives a rename, unlike its normalized key.
export async function getInitialCategory(tx, userId, requestKey) {
  const marker = and(
    eq(categories.userId, userId),
    eq(categories.isInitialAmount, true),
  );
  const findMarker = () =>
    tx.select().from(categories).where(marker).for("update");

  const [marked] = await findMarker();
  if (marked) return marked.id;
  const key = "initial amount";
  const label = "Initial Amount";
  const filter = and(eq(categories.userId, userId), eq(categories.key, key));
  const [created] = await tx
    .insert(categories)
    .values({ userId, key, label, isInitialAmount: true })
    .onConflictDoNothing({ target: [categories.userId, categories.key] })
    .returning();
  if (created) {
    const [keyRow] = await tx
      .insert(idempotencyKeys)
      .values({
        userId,
        key: requestKey,
        type: "category",
        hash: hashPayload([key, label]),
      })
      .returning({ id: idempotencyKeys.id });
    await tx
      .update(categories)
      .set({ idempotencyKeyId: keyRow.id })
      .where(owned(categories, userId, created.id));
    return created.id;
  }
  const [existing] = await tx
    .select()
    .from(categories)
    .where(filter)
    .for("update");
  if (!existing) throw new Error("Initial amount category disappeared");
  await tx
    .update(categories)
    .set({ isInitialAmount: true })
    .where(owned(categories, userId, existing.id));
  return existing.id;
}
