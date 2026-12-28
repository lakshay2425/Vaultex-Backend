import createHttpError from "http-errors";
import { createApiError } from "../utilis/apiError.js";
import { returnResponse } from "../utilis/returnResponse.js";
import {
  balanceIdSchema,
  idempotencyHeaderSchema,
} from "../validationSchemas/transaction.js";
import {
  createOccasionSchema,
  updateOccasionSchema,
  occasionEntriesSchema,
  occasionPageSchema,
  availableTransactionsPageSchema,
} from "../validationSchemas/occasion.js";
import {
  listOccasionsService,
  getOccasionService,
  availableTransactionsService,
  createOccasionService,
  updateOccasionService,
  deleteOccasionService,
  addEntriesService,
  removeEntryService,
} from "../services/occasion.js";

const invalid = () =>
  createHttpError(400, "Invalid occasion data, ID or pagination");

const failure = (result) =>
  createApiError(result.errorType, result.message, result.errorCode);

const parseId = (req) => balanceIdSchema.safeParse(req.params.occasionId);

const parseKey = (req) =>
  idempotencyHeaderSchema.safeParse({
    idempotencyKey: req.get("X-Idempotency-Key"),
  });

export const listOccasions = async (req, res, next) => {
  try {
    const query = occasionPageSchema.safeParse(req.query);
    if (!query.success) return next(invalid());
    const result = await listOccasionsService({
      userId: req.user.userId,
      ...query.data,
    });
    returnResponse("Occasions fetched successfully", res, 200, {
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const getOccasion = async (req, res, next) => {
  try {
    const id = parseId(req);
    const query = occasionPageSchema.safeParse(req.query);
    if (!id.success || !query.success) return next(invalid());
    const result = await getOccasionService({
      userId: req.user.userId,
      id: id.data,
      ...query.data,
    });
    if (result.errorType) return next(failure(result));
    returnResponse("Occasion fetched successfully", res, 200, { data: result });
  } catch (error) {
    next(error);
  }
};

export const availableTransactions = async (req, res, next) => {
  try {
    const id = parseId(req);
    const query = availableTransactionsPageSchema.safeParse(req.query);
    if (!id.success || !query.success) return next(invalid());
    const result = await availableTransactionsService({
      userId: req.user.userId,
      id: id.data,
      ...query.data,
    });
    if (result.errorType) return next(failure(result));
    returnResponse("Available transactions fetched successfully", res, 200, {
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const createOccasion = async (req, res, next) => {
  try {
    const body = createOccasionSchema.safeParse(req.body ?? {});
    const key = parseKey(req);
    if (!body.success || !key.success) return next(invalid());
    const result = await createOccasionService({
      userId: req.user.userId,
      ...body.data,
      ...key.data,
    });
    if (result.errorType) return next(failure(result));
    returnResponse(
      "Occasion created successfully",
      res,
      result.replay ? 200 : 201,
      { data: { occasion: result.occasion } },
      result.replay ? { "Idempotency-Replay": "true" } : {},
    );
  } catch (error) {
    next(error);
  }
};

export const updateOccasion = async (req, res, next) => {
  try {
    const id = parseId(req);
    const body = updateOccasionSchema.safeParse(req.body ?? {});
    if (!id.success || !body.success) return next(invalid());
    const result = await updateOccasionService({
      userId: req.user.userId,
      id: id.data,
      ...body.data,
    });
    if (result.errorType) return next(failure(result));
    returnResponse("Occasion updated successfully", res, 200, {
      data: { occasion: result.occasion },
    });
  } catch (error) {
    next(error);
  }
};

export const deleteOccasion = async (req, res, next) => {
  try {
    const id = parseId(req);
    if (!id.success) return next(invalid());
    const result = await deleteOccasionService({
      userId: req.user.userId,
      id: id.data,
    });
    if (result.errorType) return next(failure(result));
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};

export const addOccasionEntries = async (req, res, next) => {
  try {
    const id = parseId(req);
    const body = occasionEntriesSchema.safeParse(req.body ?? {});
    if (!id.success || !body.success) return next(invalid());
    const result = await addEntriesService({
      userId: req.user.userId,
      id: id.data,
      ...body.data,
    });
    if (result.errorType) return next(failure(result));
    returnResponse("Occasion entries linked successfully", res, 200, {
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const removeOccasionEntry = async (req, res, next) => {
  try {
    const id = parseId(req);
    const transactionId = balanceIdSchema.safeParse(req.params.transactionId);
    if (!id.success || !transactionId.success) return next(invalid());
    const result = await removeEntryService({
      userId: req.user.userId,
      id: id.data,
      transactionId: transactionId.data,
    });
    if (result.errorType) return next(failure(result));
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
