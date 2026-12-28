import { suggestedTransactionRepository } from "../repositories/suggested-transaction.js";
import {
  SUGGESTED_TYPE,
  limitError,
} from "../repositories/suggestedHelpers.js";
import { idempotencyHeaderSchema } from "../validationSchemas/transaction.js";
import { createApiError } from "../utilis/apiError.js";

export const checkSuggestedTransactionLimit =
  ({ onTransaction = false } = {}) =>
  async (req, _res, next) => {
    if (onTransaction && req.body?.saveAsSuggested !== true) return next();
    try {
      const key = idempotencyHeaderSchema.safeParse({
        idempotencyKey: req.get("X-Idempotency-Key"),
      });
      // Let input validation report a malformed idempotency header.
      if (!key.success) return next();
      const allowed = await suggestedTransactionRepository.canCreate({
        userId: req.user.userId,
        type: onTransaction ? "transaction" : SUGGESTED_TYPE,
        key: key.data.idempotencyKey,
      });
      if (!allowed) {
        const result = limitError();
        return next(
          createApiError(result.errorType, result.message, result.errorCode),
        );
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
