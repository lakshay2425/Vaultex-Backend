export const listCategoriesService = async (
  { userId },
  { categoryRepository },
) => ({
  success: true,
  categories: await categoryRepository.findForUser(userId),
});

export const createCategoryService = async (input, { categoryRepository }) => {
  const result = await categoryRepository.createForUser(input);
  return { success: !result.errorType, ...result };
};

export const renameCategoryService = async (input, { categoryRepository }) => {
  const result = await categoryRepository.renameForUser(input);
  return { success: !result.errorType, ...result };
};

export const deleteCategoryService = async (input, { categoryRepository }) => {
  const result = await categoryRepository.deleteForUser(input);
  return { success: !result.errorType, ...result };
};
