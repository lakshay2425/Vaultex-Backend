import createHttpError from "http-errors";
import { balanceIdSchema } from "../validationSchemas/transaction.js";

export const checkOwnerShip = ({ repository }) => {
  return async (req, res, next) => {
    try {
      const transactionId = req.transactionId;
      const userId = req.user?.userId;

      const transactionInfo = await repository.findById(transactionId, userId);

      if (!transactionInfo) {
        return next(createHttpError(404, "Transaction not found"));
      }

      req.transactionId = transactionId;
      next();
    } catch (error) {
      next(error);
    }
  };
};

export const checkBalanceOwnership =
  ({ repository }) =>
  async (req, _res, next) => {
    try {
      const userId = req.user?.userId;
      if (!userId) return next(createHttpError(401, "Unauthorized"));
      const parsed = balanceIdSchema.safeParse(req.body?.balanceId);
      if (!parsed.success)
        return next(createHttpError(400, "Missing or invalid balance ID"));
      const owned = await repository.findById(parsed.data, userId);
      if (!owned) return next(createHttpError(404, "Balance not found"));
      req.balanceId = owned.id;
      return next();
    } catch (error) {
      return next(error);
    }
  };
