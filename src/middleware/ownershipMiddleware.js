import createHttpError from "http-errors";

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
