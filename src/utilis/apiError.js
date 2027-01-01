import createHttpError from "http-errors";

export const createApiError = (status, message, code) => {
  const error = createHttpError(status, message);
  if (code) error.apiCode = code;
  return error;
};
