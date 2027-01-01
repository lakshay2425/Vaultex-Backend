export const getLabBalanceService = async ({ userId }, dependencies) => {
  const { labRepository } = dependencies;
  const balancePaise = await labRepository.getBalanceForUser(userId);
  if (balancePaise === null)
    return {
      success: false,
      errorType: 404,
      message: "Lab balance not found",
    };
  return { success: true, balancePaise };
};

export const createLabTransactionService = async (input, dependencies) => {
  const { labRepository } = dependencies;
  const result = await labRepository.createTransaction(input);
  if (result.errorType) return { success: false, ...result };
  return {
    success: true,
    replay: result.replay,
    transactionID: result.transaction._id,
    transactionData: result.transaction,
    balancePaise: result.balancePaise,
  };
};

export const deleteLabTransactionService = async (input, dependencies) => {
  const { labRepository } = dependencies;
  const result = await labRepository.deleteTransaction(input);
  if (!result)
    return {
      success: false,
      errorType: 404,
      message: "Lab transaction not found",
    };
  return { success: true, ...result };
};

export const deleteAllLabTransactionsService = async (
  { userId },
  dependencies,
) => {
  const { labRepository } = dependencies;
  const result = await labRepository.deleteAllTransactions(userId);
  if (!result)
    return {
      success: false,
      errorType: 404,
      message: "Lab balance not found",
    };
  return {
    success: true,
    message: result.deletedCount
      ? "Lab transactions deleted successfully"
      : "No lab transactions to delete",
    ...result,
  };
};
