import { transactionModel } from "../schema/transaction.js";
import { dbOperation } from "../utilis/advanceFunctions.js";

const analyticsPipeline = (matchQuery) => [
    { $match: matchQuery },
    {
        $facet: {
            totals: [
                {
                    $group: {
                        _id: null,
                        totalIncome: { $sum: { $cond: [{ $eq: ["$type", "income"] }, "$amount", 0] } },
                        totalExpense: { $sum: { $cond: [{ $eq: ["$type", "expense"] }, "$amount", 0] } },
                        count: { $sum: 1 }
                    }
                },
                { $project: { _id: 0 } }
            ],
            categoryBreakdown: [
                {
                    $group: {
                        _id: "$category",
                        netBalance: {
                            $sum: {
                                $cond: [
                                    { $eq: ["$type", "income"] },
                                    "$amount",
                                    { $multiply: ["$amount", -1] }
                                ]
                            }
                        }
                    }
                },
                { $sort: { netBalance: -1 } }
            ]
        }
    }
];

export const createTransactionRepository = ({ model, runDbOperation }) => ({
    findByIdempotencyKey: (idempotencyKey) => runDbOperation(
        () => model.findOne({ idempotencyKey }).lean(),
        "Failed to check idempotency key"
    ),

    findById: (transactionId) => runDbOperation(
        () => model.findById(transactionId),
        "Failed to retrive transaction record"
    ),

    findForUser: ({ userId, type, category }) => {
        const matchQuery = { deletedAt: null, userId };
        if (type) matchQuery.type = type;
        if (category) matchQuery.category = category;

        return runDbOperation(
            () => model.find(matchQuery).sort({ date: -1 }).lean(),
            "Failed to fetch transactions"
        );
    },

    create: (transactionDoc) => model.create(transactionDoc),

    updateForUser: ({ transactionId, userId, updateData }) => runDbOperation(
        () => model.findOneAndUpdate(
            { _id: transactionId, userId, deletedAt: null },
            { $set: updateData },
            { returnDocument: "after" }
        ),
        "Failed to update the transaction record"
    ),

    softDeleteForUser: ({ transactionId, userId, deletedAt }) => runDbOperation(
        () => model.findOneAndUpdate(
            { _id: transactionId, userId },
            { $set: { deletedAt } },
            { returnDocument: "after" }
        ),
        "Failed to delete the transaction record"
    ),

    softDeleteLabTransactions: ({ userId, labCategories, deletedAt }) => runDbOperation(
        () => model.updateMany(
            {
                userId,
                deletedAt: null,
                category: { $in: labCategories }
            },
            { $set: { deletedAt } }
        ),
        "Failed to delete lab transactions"
    ),

    getBalanceTotals: (userId) => runDbOperation(
        () => model.aggregate([
            { $match: { userId, deletedAt: null } },
            { $group: { _id: "$type", totalAmount: { $sum: "$amount" } } }
        ]),
        "Failed to fetch balance data"
    ),

    getAnalytics: (matchQuery) => runDbOperation(
        () => model.aggregate(analyticsPipeline(matchQuery)),
        "Failed to fetch analytics data"
    )
});

export const transactionRepository = createTransactionRepository({
    model: transactionModel,
    runDbOperation: dbOperation
});
