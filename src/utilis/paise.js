export const asPaiseNumber = (value) => {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount))
    throw new RangeError("Amount exceeds safe JSON integer range");
  return amount;
};
