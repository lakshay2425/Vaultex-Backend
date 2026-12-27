import { transactionRepository } from "../repositories/transaction.js";
import { returnResponse } from "../utilis/returnResponse.js";
import { getAnalyticsService } from "../services/analytics.js";

export const getAnalytics = async (req, res, next) => {
  try {
    const matchQuery = {
      deletedAt: null,
      userId: req.user.userId,
    };

    const analyticsData = await getAnalyticsService(matchQuery, {
      transactionRepository,
    });

    returnResponse(
      "Analytics data retrieved successfully",
      res,
      200,
      analyticsData,
    );
  } catch (error) {
    next(error);
  }
};
