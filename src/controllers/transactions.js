import { transactionRepository } from "../repositories/transaction.js";
import {
  transactionSchema,
  updateTransactionSchema,
  idempotencyHeaderSchema,
  getTransactionsQuerySchema,
  getTransactionPageQuerySchema,
  hasPageQuery,
} from "../validationSchemas/transaction.js";
import { resolveTransactionPageQuery } from "../utilis/transactionPagination.js";
import { returnResponse } from "../utilis/returnResponse.js";
import createHttpError from "http-errors";
import { createApiError } from "../utilis/apiError.js";
import {
  createTransactionService,
  deleteTransactionService,
  getUserTransactionsService,
  updateTransactionService,
} from "../services/transaction.js";

export const getUserTransactions = async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const paginated = hasPageQuery(req.query);
    const validatedQuery = (paginated
      ? getTransactionPageQuerySchema : getTransactionsQuerySchema).safeParse(req.query);
    if (!validatedQuery.success) {
      return next(createHttpError(400, "Invalid query parameters"));
    }

    const input = paginated
      ? resolveTransactionPageQuery({ userId, ...validatedQuery.data })
      : { userId, ...validatedQuery.data };
    if (!input) return next(createHttpError(400, "Invalid cursor for these filters"));

    const transactionInfo = await getUserTransactionsService(input, { transactionRepository });

    if (!transactionInfo.success) {
      return next(
        createApiError(
          transactionInfo.errorType || 500,
          transactionInfo.message,
          transactionInfo.errorCode,
        ),
      );
    }

    returnResponse(transactionInfo.message, res, 200, transactionInfo.data,
      paginated ? { "Cache-Control": "no-store" } : {});
  } catch (error) {
    next(error);
  }
};

export const createTransactionHandler =
  (transactionRepository) => async (req, res, next) => {
    try {
      const idempotencyValidation = idempotencyHeaderSchema.safeParse({
        idempotencyKey: req.headers["x-idempotency-key"],
      });
      if (!idempotencyValidation.success) {
        return next(
          createHttpError(400, "Missing or invalid x-idempotency-key header"),
        );
      }
      const idempotencyKey = idempotencyValidation.data.idempotencyKey;

      const validatedData = transactionSchema.safeParse(req.body);
      if (!validatedData.success) {
        console.error("Validation errors:", validatedData.error.errors);
        return next(createHttpError(400, "Invalid data"));
      }

      const userId = req.user.userId;
      const transactionInfo = await createTransactionService(
        {
          userId,
          idempotencyKey,
          ...validatedData.data,
          balanceId: req.balanceId,
        },
        {
          transactionRepository,
        },
      );

      if (!transactionInfo.success) {
        return next(
          createApiError(
            transactionInfo.errorType || 500,
            transactionInfo.message,
            transactionInfo.errorCode,
          ),
        );
      }

      if (transactionInfo.replay) {
        return returnResponse(
          transactionInfo.message,
          res,
          200,
          transactionInfo.data,
          { "Idempotency-Replay": "true" },
        );
      }

      returnResponse(transactionInfo.message, res, 201, transactionInfo.data);
    } catch (error) {
      next(error);
    }
  };

export const createTransaction = createTransactionHandler(
  transactionRepository,
);

export const deleteTransaction = async (req, res, next) => {
  try {
    const transactionInfo = await deleteTransactionService(
      { transactionId: req.transactionId, userId: req.user?.userId },
      {
        transactionRepository,
      },
    );
    if (!transactionInfo.success) {
      return next(
        createApiError(
          transactionInfo.errorType || 500,
          transactionInfo.message,
          transactionInfo.errorCode,
        ),
      );
    }

    returnResponse(transactionInfo.message, res, 200);
  } catch (error) {
    next(error);
  }
};

export const updateTransaction = async (req, res, next) => {
  try {
    const validatedData = updateTransactionSchema.safeParse(req.body);
    if (!validatedData.success) {
      return next(createHttpError(400, "Invalid data"));
    }

    const userId = req.user.userId;
    const transactionInfo = await updateTransactionService(
      {
        userId,
        transactionId: req.transactionId,
        payload: validatedData.data,
      },
      {
        transactionRepository,
      },
    );

    if (!transactionInfo.success) {
      return next(
        createApiError(
          transactionInfo.errorType || 500,
          transactionInfo.message,
          transactionInfo.errorCode,
        ),
      );
    }

    returnResponse(transactionInfo.message, res, 200, transactionInfo.data);
  } catch (error) {
    next(error);
  }
};
