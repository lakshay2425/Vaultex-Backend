export const getBalancesService = async ({ userId }, dependencies) => {
  const { balanceRepository } = dependencies;
  const balances = await balanceRepository.findForUser(userId);
  return { success: true, balances };
};

export const createBalanceService = async (
  { userId, label, initialAmount },
  dependencies,
) => {
  const { balanceRepository } = dependencies;
  const result = await balanceRepository.createForUser({
    userId,
    label,
    initialAmount,
  });
  if (result.errorType) return { success: false, ...result };
  return { success: true, balance: result.balance };
};

export const renameBalanceService = async (input, { balanceRepository }) => {
  const result = await balanceRepository.renameForUser(input);
  return { success: !result.errorType, ...result };
};

export const deleteBalanceService = async (input, { balanceRepository }) => {
  const result = await balanceRepository.deleteForUser(input);
  return { success: !result.errorType, ...result };
};
