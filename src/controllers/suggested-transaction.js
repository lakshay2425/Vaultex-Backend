import createHttpError from "http-errors";
import { createApiError } from "../utilis/apiError.js";
import { returnResponse } from "../utilis/returnResponse.js";
import {
  balanceIdSchema,
  idempotencyHeaderSchema,
} from "../validationSchemas/transaction.js";
import {
  createSuggestedSchema,
  updateSuggestedSchema,
  useSuggestedSchema,
} from "../validationSchemas/suggested-transaction.js";
import {
  listSuggestedService,
  createSuggestedService,
  updateSuggestedService,
  deleteSuggestedService,
  useSuggestedService,
} from "../services/suggested-transaction.js";

const fail = (result) =>
  createApiError(result.errorType, result.message, result.errorCode);

const invalid = () =>
  createHttpError(400, "Invalid suggested transaction data or ID");

const parseId = (req) =>
  balanceIdSchema.safeParse(req.params.suggestedTransactionId);

const parseKey = (req) =>
  idempotencyHeaderSchema.safeParse({
    idempotencyKey: req.get("X-Idempotency-Key"),
  });

export const getSuggestedTransactions = async (req, res, next) => {
  try {
    const suggestedTransactions = await listSuggestedService(req.user.userId);
    returnResponse("Suggested transactions fetched successfully", res, 200, {
      data: { suggestedTransactions },
    });
  } catch (error) {
    next(error);
  }
};

export const createSuggestedTransaction = async (req, res, next) => {
  try {
    const body = createSuggestedSchema.safeParse(req.body ?? {});
    const key = parseKey(req);
    if (!body.success || !key.success) return next(invalid());
    const result = await createSuggestedService({
      userId: req.user.userId,
      ...body.data,
      ...key.data,
    });
    if (result.errorType) return next(fail(result));
    returnResponse(
      "Suggested transaction created successfully",
      res,
      result.replay ? 200 : 201,
      { data: { suggestedTransaction: result.suggestedTransaction } },
      result.replay ? { "Idempotency-Replay": "true" } : {},
    );
  } catch (error) {
    next(error);
  }
};

export const updateSuggestedTransaction = async (req, res, next) => {
  try {
    const id = parseId(req);
    const body = updateSuggestedSchema.safeParse(req.body ?? {});
    if (!id.success || !body.success) return next(invalid());
    const result = await updateSuggestedService({
      userId: req.user.userId,
      id: id.data,
      ...body.data,
    });
    if (result.errorType) return next(fail(result));
    returnResponse("Suggested transaction updated successfully", res, 200, {
      data: { suggestedTransaction: result.suggestedTransaction },
    });
  } catch (error) {
    next(error);
  }
};

export const deleteSuggestedTransaction = async (req, res, next) => {
  try {
    const id = parseId(req);
    if (!id.success) return next(invalid());
    const result = await deleteSuggestedService({
      userId: req.user.userId,
      id: id.data,
    });
    if (result.errorType) return next(fail(result));
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};

export const useSuggestedTransaction = async (req, res, next) => {
  try {
    const id = parseId(req);
    const body = useSuggestedSchema.safeParse(req.body ?? {});
    const key = parseKey(req);
    if (!id.success || !body.success || !key.success) return next(invalid());
    const result = await useSuggestedService({
      userId: req.user.userId,
      id: id.data,
      ...body.data,
      ...key.data,
    });
    if (result.errorType) return next(fail(result));
    returnResponse(
      result.replay
        ? "This transaction has already been processed"
        : "Transaction created successfully",
      res,
      result.replay ? 200 : 201,
      {
        transactionID: result.transaction._id,
        transactionData: result.transaction,
        balancePaise: result.balancePaise,
      },
      result.replay ? { "Idempotency-Replay": "true" } : {},
    );
  } catch (error) {
    next(error);
  }
};
