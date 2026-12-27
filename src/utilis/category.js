export function normalizeCategory(value) {
  if (typeof value !== "string" || !value.trim())
    throw new Error("Category must not be blank");
  const key = value.trim().toLowerCase();
  if (key.length > 50)
    throw new Error("Normalized category exceeds 50 characters");
  const label = key.charAt(0).toUpperCase() + key.slice(1);
  if (label.length > 50)
    throw new Error("Category label exceeds 50 characters");
  return { key, label };
}
