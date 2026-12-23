import { transactionRepository } from '../repositories/transaction.js';
import { transactionSchema, updateTransactionSchema, idempotencyHeaderSchema, getTransactionsQuerySchema } from '../validationSchemas/transaction.js';
import { returnResponse } from '../utilis/returnResponse.js';
import createHttpError from 'http-errors';
import { LAB_CATEGORIES } from '../constants/labCategories.js';
import { createTransactionService, deleteLabTransactionsService, deleteTransactionService, getUserTransactionsService, updateTransactionService } from '../services/transaction.js';

export const balanceCache = {} // Structure: { userId: { status: "processing" | "idle", processingIdempotencyKey: string | null, lastUpdatedAt: Number } }

export const getUserTransactions = async (req, res, next) => {
    try {
        const userId = req.user.userId;
        const validatedQuery = getTransactionsQuerySchema.safeParse(req.query);
        if (!validatedQuery.success) {
            return next(createHttpError(400, "Invalid query parameters"));
        }

        const transactionInfo = await getUserTransactionsService(
            {
                userId,
                type: validatedQuery.data.type?.toLowerCase(),
                category: validatedQuery.data.category
            },
            { transactionRepository }
        );

        if (!transactionInfo.success) {
            return next(createHttpError(transactionInfo.errorType || 500, transactionInfo.message, transactionInfo.code ? {code:transactionInfo.code} : {}));
        }

        returnResponse(transactionInfo.message, res, 200, transactionInfo.data);
    } catch (error) {
        next(error);
    }
}

export const createTransaction = async (req, res, next) => {
    try {
        const idempotencyValidation = idempotencyHeaderSchema.safeParse({ idempotencyKey: req.headers["x-idempotency-key"] });
        if (!idempotencyValidation.success) {
            return next(createHttpError(400, "Missing or invalid x-idempotency-key header"));
        }
        const idempotencyKey = idempotencyValidation.data.idempotencyKey;

        const validatedData = transactionSchema.safeParse(req.body);
        if (!validatedData.success) {
            console.error(validatedData.error.format());
            console.error("Validation errors:", validatedData.error.errors);
            return next(createHttpError(400, "Invalid data"));
        }

        const userId = req.user.userId;
        const transactionInfo = await createTransactionService(
            {
                userId,
                idempotencyKey,
                ...validatedData.data
            },
            {
                transactionRepository
            }
        );

        if (!transactionInfo.success) {
            return next(createHttpError(transactionInfo.errorType || 500, transactionInfo.message, transactionInfo.code ? { code: transactionInfo.code } : {}));
        }

        if (transactionInfo.replay) {
            return returnResponse(
                transactionInfo.message,
                res,
                200,
                transactionInfo.data,
                { "Idempotency-Replay": "true" }
            );
        }

        returnResponse(transactionInfo.message, res, 201, transactionInfo.data);
    } catch (error) {
        next(error);
    }
};

export const deleteLabTransactions = async (req, res, next) => {
    try {
        const userId = req.user.userId;

        const transactionInfo = await deleteLabTransactionsService(
            { userId, labCategories: LAB_CATEGORIES },
            {
                transactionRepository
            }
        );

        if (!transactionInfo.success) {
            return next(createHttpError(transactionInfo.errorType || 500, transactionInfo.message));
        }

        returnResponse(transactionInfo.message, res, 200, transactionInfo.data);
    } catch (error) {
        next(error);
    }
};

export const deleteTransaction = async (req, res, next) => {
    try {
        const transactionInfo = await deleteTransactionService(
            { transaction: req.transaction },
            {
                transactionRepository
            }
        );
        if (!transactionInfo.success) {
            return next(createHttpError(transactionInfo.errorType || 500, transactionInfo.message));
        }

        returnResponse(transactionInfo.message, res, 200);
    } catch (error) {
        next(error);
    }
}

export const updateTransaction = async (req, res, next) => {
    try {
        const validatedData = updateTransactionSchema.safeParse(req.body);
        if (!validatedData.success) {
            return next(createHttpError(400, 'Invalid data'));
        }

        const userId = req.user.userId;
        const transactionInfo = await updateTransactionService(
            {
                userId,
                transaction: req.transaction,
                payload: validatedData.data
            },
            {
                transactionRepository
            }
        );

        if (!transactionInfo.success) {
            return next(createHttpError(transactionInfo.errorType || 500, transactionInfo.message));
        }

        returnResponse(transactionInfo.message, res, 200, transactionInfo.data);
    } catch (error) {
        next(error);
    }
}
