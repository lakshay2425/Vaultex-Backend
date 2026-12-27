export const getUserTransactionsService = async (
  input,
  { transactionRepository },
) => {
  const transactions = await transactionRepository.findForUser(input);
  return {
    success: true,
    message: "Transactions fetched successfully",
    data: { transactions },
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
    },
  };
};
export const updateTransactionService = async (
  { userId, transaction, payload },
  { transactionRepository },
) => {
  const updateData = Object.fromEntries(
    Object.entries(payload).filter(
      ([k, v]) =>
        ["amount", "category", "description"].includes(k) && v !== undefined,
    ),
  );
  if (!Object.keys(updateData).length)
    return {
      success: false,
      errorType: 400,
      message: "No valid fields provided for update",
    };
  const result = await transactionRepository.updateForUser({
    transactionId: transaction._id,
    userId,
    updateData,
  });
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
  { transaction },
  { transactionRepository },
) => {
  const deleted = await transactionRepository.softDeleteForUser({
    transactionId: transaction._id,
    userId: transaction.userId,
    deletedAt: new Date(),
  });
  return deleted
    ? { success: true, message: "Transaction deleted successfully" }
    : {
        success: false,
        errorType: 400,
        message: "This transaction has already been deleted",
      };
};
export const deleteLabTransactionsService = async (
  { userId, labCategories },
  { transactionRepository },
) => {
  const { modifiedCount: deletedCount, balance } =
    await transactionRepository.softDeleteLabTransactions({
      userId,
      labCategories,
      deletedAt: new Date(),
    });
  return {
    success: true,
    message: deletedCount
      ? "Lab transactions deleted successfully"
      : "No lab transactions to delete",
    data: { deletedCount, balance },
  };
};
