import { createHash } from "node:crypto";

export const TRANSACTION_PAGE_SIZE = 20;

export function daysInMonth(year, month) {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function validCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  return year >= 1 && month >= 1 && month <= 12 &&
    day >= 1 && day <= daysInMonth(year, month);
}

export function isTimeZone(value) {
  // Accept IANA names (including UTC/GMT and compatible aliases), not offsets.
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function currentMonth(timeZone, now) {
  const fields = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit",
  }).formatToParts(now);
  const year = fields.find((part) => part.type === "year").value;
  const month = fields.find((part) => part.type === "month").value;
  const prefix = `${year.padStart(4, "0")}-${month}`;
  return {
    startDate: `${prefix}-01`,
    endDate: `${prefix}-${daysInMonth(Number(year), Number(month))}`,
  };
}

const fingerprint = ({ userId, startDate, endDate, timeZone, type, balanceId, categoryIds, search }) =>
  createHash("sha256").update(JSON.stringify([
    userId, startDate, endDate, timeZone, type ?? null,
    balanceId ?? null, categoryIds ?? [], search ?? "",
  ])).digest("hex");

const uuid7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{6}Z$/;

function decodeCursor(raw, filters) {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(raw)) return null;
  try {
    const text = Buffer.from(raw, "base64url").toString("utf8");
    if (Buffer.from(text, "utf8").toString("base64url") !== raw) return null;
    const value = JSON.parse(text);
    if (!Array.isArray(value) || value.length !== 3) return null;
    const [date, id, scope] = value;
    if (typeof date !== "string" || !timestamp.test(date) ||
      !validCalendarDate(date.slice(0, 10)) ||
      typeof id !== "string" || !uuid7.test(id) ||
      scope !== fingerprint(filters)) return null;
    return { date, id };
  } catch {
    return null;
  }
}

// Cursor is a boundary, not an authorization token. Every page reapplies ownership.
export function encodeTransactionCursor(date, id, filters) {
  return Buffer.from(JSON.stringify([date, id, fingerprint(filters)]), "utf8")
    .toString("base64url");
}

export function resolveTransactionPageQuery(input, now = new Date()) {
  const filters = {
    ...input,
    ...(input.startDate === undefined ? currentMonth(input.timeZone, now) : {}),
  };
  const boundary = input.cursor ? decodeCursor(input.cursor, filters) : null;
  if (input.cursor && !boundary) return null;
  return { ...filters, boundary };
}
