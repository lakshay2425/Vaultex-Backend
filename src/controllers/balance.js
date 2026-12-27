import createHttpError from "http-errors";
import { balanceRepository } from "../repositories/balance.js";
import {
  createBalanceService,
  getBalancesService,
  renameBalanceService,
  deleteBalanceService,
} from "../services/balance.js";
import { balanceIdSchema } from "../validationSchemas/transaction.js";
import {
  createBalanceSchema,
  renameBalanceSchema,
} from "../validationSchemas/balance.js";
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
      { userId: req.user.userId, ...validation.data },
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

export const renameBalance = async (req, res, next) => {
  try {
    const id = balanceIdSchema.safeParse(req.params.balanceId);
    const label = renameBalanceSchema.safeParse(req.body ?? {});
    if (!id.success || !label.success)
      return next(createHttpError(400, "Invalid balance ID or label"));
    const result = await renameBalanceService(
      { userId: req.user.userId, id: id.data, ...label.data },
      { balanceRepository },
    );
    if (!result.success)
      return next(
        createApiError(result.errorType, result.message, result.errorCode),
      );
    returnResponse("Balance renamed successfully", res, 200, {
      data: { balance: result.balance },
    });
  } catch (error) {
    next(error);
  }
};

export const deleteBalance = async (req, res, next) => {
  try {
    const id = balanceIdSchema.safeParse(req.params.balanceId);
    if (!id.success) return next(createHttpError(400, "Invalid balance ID"));
    const result = await deleteBalanceService(
      { userId: req.user.userId, id: id.data },
      { balanceRepository },
    );
    if (!result.success)
      return next(
        createApiError(result.errorType, result.message, result.errorCode),
      );
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
