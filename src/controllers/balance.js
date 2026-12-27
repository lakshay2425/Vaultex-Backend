import createHttpError from "http-errors";
import { balanceRepository } from "../repositories/balance.js";
import {
  createBalanceService,
  getBalancesService,
} from "../services/balance.js";
import { createBalanceSchema } from "../validationSchemas/balance.js";
import { createApiError } from "../utilis/apiError.js";
import { returnResponse } from "../utilis/returnResponse.js";

export const getBalances = async (req, res, next) => {
  try {
    const result = await getBalancesService(
      { userId: req.user.userId },
      { balanceRepository },
    );
    returnResponse("Balances fetched successfully", res, 200, {
      data: { balances: result.balances },
    });
  } catch (error) {
    next(error);
  }
};

export const createBalance = async (req, res, next) => {
  try {
    const validation = createBalanceSchema.safeParse(req.body ?? {});
    if (!validation.success) return next(createHttpError(400, "Invalid data"));

    const result = await createBalanceService(
      { userId: req.user.userId, label: validation.data.label },
      { balanceRepository },
    );
    if (!result.success)
      return next(
        createApiError(result.errorType, result.message, result.errorCode),
      );

    returnResponse("Balance created successfully", res, 201, {
      data: { balance: result.balance },
    });
  } catch (error) {
    next(error);
  }
};
