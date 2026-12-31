import createHttpError from "http-errors";
import { createApiError } from "../utilis/apiError.js";
import { returnResponse } from "../utilis/returnResponse.js";
import {
  balanceIdSchema,
  idempotencyHeaderSchema,
} from "../validationSchemas/transaction.js";
import {
  createTransferSchema,
  reverseTransferSchema,
  transferPageSchema,
} from "../validationSchemas/transfer.js";
import { resolveTransferPageQuery } from "../utilis/transferPagination.js";
import {
  createTransferService,
  reverseTransferService,
  listTransfersService,
} from "../services/transfer.js";

const failure = (result) =>
  createApiError(result.errorType, result.message, result.errorCode);

const requestKey = (req) =>
  idempotencyHeaderSchema.safeParse({
    idempotencyKey: req.get("X-Idempotency-Key"),
  });

function writeResponse(result, message, res, next) {
  if (result.errorType) return next(failure(result));
  returnResponse(
    message,
    res,
    result.replay ? 200 : 201,
    { transfer: result.transfer },
    result.replay ? { "Idempotency-Replay": "true" } : {},
  );
}

export const createTransfer = async (req, res, next) => {
  try {
    const body = createTransferSchema.safeParse(req.body ?? {});
    const key = requestKey(req);
    if (!body.success || !key.success)
      return next(
        createHttpError(400, "Invalid transfer data or idempotency key"),
      );
    const result = await createTransferService({
      userId: req.user.userId,
      ...body.data,
      ...key.data,
    });
    return writeResponse(result, "Transfer recorded successfully", res, next);
  } catch (error) {
    next(error);
  }
};

export const reverseTransfer = async (req, res, next) => {
  try {
    const transferId = balanceIdSchema.safeParse(req.params.transferId);
    const body = reverseTransferSchema.safeParse(req.body ?? {});
    const key = requestKey(req);
    if (!transferId.success || !body.success || !key.success)
      return next(
        createHttpError(
          400,
          "Invalid transfer ID, reversal data or idempotency key",
        ),
      );
    const result = await reverseTransferService({
      userId: req.user.userId,
      transferId: transferId.data,
      ...key.data,
    });
    return writeResponse(result, "Transfer reversed successfully", res, next);
  } catch (error) {
    next(error);
  }
};

export const listTransfers = async (req, res, next) => {
  try {
    const query = transferPageSchema.safeParse(req.query);
    if (!query.success)
      return next(createHttpError(400, "Invalid transfer query parameters"));
    const input = resolveTransferPageQuery({
      userId: req.user.userId,
      ...query.data,
    });
    if (!input)
      return next(createHttpError(400, "Invalid cursor for these filters"));
    const result = await listTransfersService(input);
    if (result.errorType) return next(failure(result));
    returnResponse("Transfers fetched successfully", res, 200, result);
  } catch (error) {
    next(error);
  }
};
