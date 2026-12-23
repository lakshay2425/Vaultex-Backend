export const checkUserExistsService = async (input, dependencies) => {
    const { userId } = input;
    const { userRepository } = dependencies;

    const user = await userRepository.findById(userId);

    return {
        success: true,
        exists: Boolean(user),
        user: user || null
    };
};

export const createUserProfileService = async (input, dependencies) => {
    const { userId, name } = input;
    const { userRepository } = dependencies;

    if (!name) {
        return {
            success: false,
            status: 400,
            message: "Name is required"
        };
    }

    const existingUser = await userRepository.findById(userId);

    if (existingUser) {
        return {
            success: false,
            status: 409,
            message: "User profile already exists"
        };
    }

    const userPayload = {
        _id: userId,
        name,
        role: "user",
        plan: "free"
    };

    const newUser = await userRepository.create(userPayload);
    if (!newUser) return {success:false,status:409,message:'User profile already exists'};

    return {
        success: true,
        user: newUser
    };
};
