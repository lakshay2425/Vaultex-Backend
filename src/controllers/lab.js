import createHttpError from "http-errors";
import { labRepository } from "../repositories/lab.js";
import {
  createLabTransactionService,
  deleteAllLabTransactionsService,
  deleteLabTransactionService,
  getLabBalanceService,
} from "../services/lab.js";
import { idempotencyHeaderSchema } from "../validationSchemas/transaction.js";
import {
  labLockModeSchema,
  labTransactionSchema,
} from "../validationSchemas/lab.js";
import { createApiError } from "../utilis/apiError.js";
import { returnResponse } from "../utilis/returnResponse.js";

export const getLabBalance = async (req, res, next) => {
  try {
    const result = await getLabBalanceService(
      { userId: req.user.userId },
      { labRepository },
    );
    if (!result.success){
      return next(createHttpError(result.errorType, result.message));
    }
    returnResponse("Lab balance fetched successfully", res, 200, {
      data: { balancePaise: result.balancePaise },
    });
  } catch (error) {
    next(error);
  }
};

export const createLabTransactionHandler = (labRepository) =>
  async (req, res, next) => {
    try {
      const idempotencyValidation = idempotencyHeaderSchema.safeParse({
        idempotencyKey: req.headers["x-idempotency-key"],
      });
      if (!idempotencyValidation.success)
        return next(
          createHttpError(400, "Missing or invalid idempotency key"),
        );

      const validation = labTransactionSchema.safeParse(req.body ?? {});
      if (!validation.success)
        return next(createHttpError(400, "Invalid data"));

      const lockModeHeader = req.get("X-Lab-Lock-Mode");
      const lockModeValidation = labLockModeSchema.safeParse(
        lockModeHeader ?? "wait",
      );
      if (!lockModeValidation.success)
        return next(
          createHttpError(400, "X-Lab-Lock-Mode must be wait or nowait"),
        );
      if (
        lockModeHeader !== undefined &&
        validation.data.category !== "Concurrency Lab"
      )
        return next(
          createHttpError(
            400,
            "X-Lab-Lock-Mode is only supported by the Concurrency Lab",
          ),
        );

      const result = await createLabTransactionService(
        {
          userId: req.user.userId,
          idempotencyKey: idempotencyValidation.data.idempotencyKey,
          ...validation.data,
          lockMode: lockModeValidation.data,
        },
        { labRepository },
      );
      if (!result.success)
        return next(
          createApiError(result.errorType, result.message, result.errorCode),
        );

      const responseHeaders = result.replay
        ? { "Idempotency-Replay": "true" }
        : {};
      returnResponse(
        result.replay
          ? "This lab transaction has already been processed"
          : "Lab transaction created successfully",
        res,
        result.replay ? 200 : 201,
        {
          data: {
            transactionID: result.transactionID,
            transactionData: result.transactionData,
            balancePaise: result.balancePaise,
          },
        },
        responseHeaders,
      );
    } catch (error) {
      next(error);
    }
  };

export const createLabTransaction =
  createLabTransactionHandler(labRepository);

export const deleteLabTransaction = async (req, res, next) => {
  try {
    const result = await deleteLabTransactionService(
      { transactionId: req.transactionId, userId: req.user.userId },
      { labRepository },
    );
    if (!result.success){
      return next(createHttpError(result.errorType, result.message));
    }
    returnResponse("Lab transaction deleted successfully", res, 204);
  } catch (error) {
    next(error);
  }
};

export const deleteAllLabTransactions = async (req, res, next) => {
  try {
    const result = await deleteAllLabTransactionsService(
      { userId: req.user.userId },
      { labRepository },
    );
    if (!result.success){
      return next(createHttpError(result.errorType, result.message));
    }
    returnResponse(result.message, res, 204);
  } catch (error) {
    next(error);
  }
};
