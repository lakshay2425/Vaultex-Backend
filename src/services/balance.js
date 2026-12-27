export const getBalancesService = async ({ userId }, dependencies) => {
  const { balanceRepository } = dependencies;
  const balances = await balanceRepository.findForUser(userId);
  return { success: true, balances };
};

export const createBalanceService = async (
  { userId, label },
  dependencies,
) => {
  const { balanceRepository } = dependencies;
  const result = await balanceRepository.createForUser({ userId, label });
  if (result.errorType) return { success: false, ...result };
  return { success: true, balance: result.balance };
};
