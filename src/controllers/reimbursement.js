import createHttpError from "http-errors";
import { createApiError } from "../utilis/apiError.js";
import { returnResponse } from "../utilis/returnResponse.js";
import {
  balanceIdSchema,
  idempotencyHeaderSchema,
} from "../validationSchemas/transaction.js";
import {
  createReimbursementSchema,
  updateReimbursementSchema,
} from "../validationSchemas/reimbursement.js";
import {
  listReimbursementsService,
  createReimbursementService,
  updateReimbursementService,
  deleteReimbursementService,
} from "../services/reimbursement.js";

const failure = (result) =>
  createApiError(result.errorType, result.message, result.errorCode);

const invalid = () => createHttpError(400, "Invalid reimbursement data or ID");

const transactionId = (req) =>
  balanceIdSchema.safeParse(req.params.transactionId);

const reimbursementId = (req) =>
  balanceIdSchema.safeParse(req.params.reimbursementId);

export const listReimbursements = async (req, res, next) => {
  try {
    const txn = transactionId(req);
    if (!txn.success) return next(invalid());
    const result = await listReimbursementsService({
      userId: req.user.userId,
      transactionId: txn.data,
    });
    if (result.errorType) return next(failure(result));
    returnResponse("Reimbursements fetched successfully", res, 200, {
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const createReimbursement = async (req, res, next) => {
  try {
    const txn = transactionId(req);
    const body = createReimbursementSchema.safeParse(req.body ?? {});
    const key = idempotencyHeaderSchema.safeParse({
      idempotencyKey: req.get("X-Idempotency-Key"),
    });
    if (!txn.success || !body.success || !key.success) return next(invalid());
    const result = await createReimbursementService({
      userId: req.user.userId,
      transactionId: txn.data,
      ...body.data,
      ...key.data,
    });
    if (result.errorType) return next(failure(result));
    const { replay, ...data } = result;
    returnResponse(
      "Reimbursement created successfully",
      res,
      replay ? 200 : 201,
      { data },
      replay ? { "Idempotency-Replay": "true" } : {},
    );
  } catch (error) {
    next(error);
  }
};

export const updateReimbursement = async (req, res, next) => {
  try {
    const txn = transactionId(req),
      id = reimbursementId(req);
    const body = updateReimbursementSchema.safeParse(req.body ?? {});
    if (!txn.success || !id.success || !body.success) return next(invalid());
    const result = await updateReimbursementService({
      userId: req.user.userId,
      transactionId: txn.data,
      id: id.data,
      ...body.data,
    });
    if (result.errorType) return next(failure(result));
    returnResponse("Reimbursement updated successfully", res, 200, {
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteReimbursement = async (req, res, next) => {
  try {
    const txn = transactionId(req),
      id = reimbursementId(req);
    if (!txn.success || !id.success) return next(invalid());
    const result = await deleteReimbursementService({
      userId: req.user.userId,
      transactionId: txn.data,
      id: id.data,
    });
    if (result.errorType) return next(failure(result));
    returnResponse("Reimbursement deleted successfully", res, 200, {
      data: result,
    });
  } catch (error) {
    next(error);
  }
};
