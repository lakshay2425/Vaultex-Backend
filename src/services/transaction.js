export const getUserTransactionsService = async (
  input,
  { transactionRepository },
) => {
  const result = input.pagination === "cursor"
    ? await transactionRepository.findPageForUser(input)
    : { transactions: await transactionRepository.findForUser(input) };
  if (result.errorType) return { success: false, ...result };
  return {
    success: true,
    message: "Transactions fetched successfully",
    data: result,
  };
};

export const createTransactionService = async (
  input,
  { transactionRepository },
) => {
  const result = await transactionRepository.create(input);
  if (result.errorType) return { success: false, ...result };
  return {
    success: true,
    replay: result.replay,
    message: result.replay
      ? "This transaction has already been processed"
      : "Transaction created successfully",
    data: {
      transactionID: result.transaction._id,
      transactionData: result.transaction,
      balancePaise: result.balancePaise,
    },
  };
};

export const updateTransactionService = async (
  { userId, transactionId, payload },
  { transactionRepository },
) => {
  const updateData = Object.fromEntries(
    Object.entries(payload).filter(
      ([k, v]) =>
        ["amount", "category", "categoryId", "description"].includes(k) &&
        v !== undefined,
    ),
  );
  if (!Object.keys(updateData).length)
    return {
      success: false,
      errorType: 400,
      message: "No valid fields provided for update",
    };
  const result = await transactionRepository.updateForUser({
    transactionId,
    userId,
    updateData,
  });
  if (result?.errorType) return { success: false, ...result };
  if (!result)
    return {
      success: false,
      errorType: 400,
      message: "Transaction has already been deleted",
    };
  return {
    success: true,
    message: "Transaction updated successfully",
    data: { transactionID: result._id, transactionData: result },
  };
};

export const deleteTransactionService = async (
  { transactionId, userId },
  { transactionRepository },
) => {
  const deleted = await transactionRepository.softDeleteForUser({
    transactionId,
    userId,
    deletedAt: new Date(),
  });
  if (deleted?.errorType) return { success: false, ...deleted };
  return deleted
    ? { success: true, message: "Transaction deleted successfully" }
    : {
        success: false,
        errorType: 400,
        message: "This transaction has already been deleted",
      };
};
