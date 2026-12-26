export const getAnalyticsService = async (matchQuery, dependencies) => {
    const { transactionRepository } = dependencies;
    const results = await transactionRepository.getAnalytics(matchQuery);

    const data = results[0];
    return {
        totals: data.totals[0] || { totalIncome: 0, totalExpense: 0, count: 0 },
        categoryBreakdown: data.categoryBreakdown
    };
};
