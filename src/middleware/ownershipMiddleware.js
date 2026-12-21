import createHttpError from "http-errors";

export const checkOwnerShip = ({ repository, fieldToCheck }) => {

    return async (req, res, next) => {
        try {
            const transactionId = req.transactionId;
            const userId = req.user?.userId;

            const transactionInfo = await repository.findById(transactionId);

            if (!transactionInfo) return next(createHttpError(404, "Transaction not found"));

            const recordOwnerId = transactionInfo[fieldToCheck]?.toString();
            const authenticatedUserId = userId?.toString();

            const isOwner = recordOwnerId === authenticatedUserId;
            if (!isOwner) {
                return next(createHttpError(403, "You're unauthorized to perform this action"));
            }

            req.transaction = transactionInfo;

            next();
        } catch (error) {
            next(error);
        }
    };
};
