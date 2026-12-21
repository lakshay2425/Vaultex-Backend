import { userModel } from "../schema/user.js";
import { dbOperation } from "../utilis/advanceFunctions.js";

export const createUserRepository = ({ model, runDbOperation }) => ({
    findById: (userId) => runDbOperation(
        () => model.findOne({ _id: userId }).lean(),
        "Failed to find user from database"
    ),

    create: (userPayload) => runDbOperation(
        () => model.create(userPayload),
        "Failed to create user profile"
    )
});

export const userRepository = createUserRepository({
    model: userModel,
    runDbOperation: dbOperation
});
