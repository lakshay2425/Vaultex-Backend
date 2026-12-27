import createHttpError from "http-errors";
import { categoryRepository } from "../repositories/category.js";
import { categoryLabelSchema } from "../validationSchemas/category.js";
import {
  balanceIdSchema,
  idempotencyHeaderSchema,
} from "../validationSchemas/transaction.js";
import {
  listCategoriesService,
  createCategoryService,
  renameCategoryService,
  deleteCategoryService,
} from "../services/category.js";
import { createApiError } from "../utilis/apiError.js";
import { returnResponse } from "../utilis/returnResponse.js";

const deps = { categoryRepository };
const failure = (result) =>
  createApiError(result.errorType || 500, result.message, result.errorCode);

export const getCategories = async (req, res, next) => {
  try {
    const result = await listCategoriesService(
      { userId: req.user.userId },
      deps,
    );
    returnResponse("Categories fetched successfully", res, 200, {
      data: { categories: result.categories },
    });
  } catch (error) {
    next(error);
  }
};

export const createCategory = async (req, res, next) => {
  try {
    const parsed = categoryLabelSchema.safeParse(req.body ?? {});
    const key = idempotencyHeaderSchema.safeParse({
      idempotencyKey: req.get("X-Idempotency-Key"),
    });
    if (!parsed.success || !key.success)
      return next(
        createHttpError(
          400,
          "Invalid category label or missing idempotency key",
        ),
      );
    const result = await createCategoryService(
      { userId: req.user.userId, ...parsed.data, ...key.data },
      deps,
    );
    if (!result.success) return next(failure(result));
    returnResponse(
      "Category created successfully",
      res,
      result.replay ? 200 : 201,
      { data: { category: result.category } },
      result.replay ? { "Idempotency-Replay": "true" } : {},
    );
  } catch (error) {
    next(error);
  }
};

export const renameCategory = async (req, res, next) => {
  try {
    const id = balanceIdSchema.safeParse(req.params.categoryId);
    const label = categoryLabelSchema.safeParse(req.body ?? {});
    if (!id.success || !label.success)
      return next(createHttpError(400, "Invalid category ID or label"));
    const result = await renameCategoryService(
      { userId: req.user.userId, id: id.data, ...label.data },
      deps,
    );
    if (!result.success) return next(failure(result));
    returnResponse("Category renamed successfully", res, 200, {
      data: { category: result.category },
    });
  } catch (error) {
    next(error);
  }
};

export const deleteCategory = async (req, res, next) => {
  try {
    const id = balanceIdSchema.safeParse(req.params.categoryId);
    if (!id.success) return next(createHttpError(400, "Invalid category ID"));
    const result = await deleteCategoryService(
      { userId: req.user.userId, id: id.data },
      deps,
    );
    if (!result.success) return next(failure(result));
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
