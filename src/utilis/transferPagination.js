import { createHash } from "node:crypto";
import { validCalendarDate } from "./transactionPagination.js";

export const TRANSFER_PAGE_SIZE = 20;
const uuid7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const timestamp =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{6}Z$/;
const scope = ({ userId, balanceId }) =>
  createHash("sha256")
    .update(JSON.stringify(["transfers", userId, balanceId ?? null]))
    .digest("hex");

export function encodeTransferCursor(date, id, filters) {
  return Buffer.from(
    JSON.stringify([date, id, scope(filters)]),
    "utf8",
  ).toString("base64url");
}

export function resolveTransferPageQuery(input) {
  if (!input.cursor) return { ...input, boundary: null };
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(input.cursor)) return null;
  try {
    const text = Buffer.from(input.cursor, "base64url").toString("utf8");
    if (Buffer.from(text, "utf8").toString("base64url") !== input.cursor)
      return null;
    const value = JSON.parse(text);
    if (!Array.isArray(value) || value.length !== 3) return null;
    const [date, id, fingerprint] = value;
    if (
      typeof date !== "string" ||
      !timestamp.test(date) ||
      !validCalendarDate(date.slice(0, 10)) ||
      typeof id !== "string" ||
      !uuid7.test(id) ||
      fingerprint !== scope(input)
    )
      return null;
    return { ...input, boundary: { date, id } };
  } catch {
    return null;
  }
}
