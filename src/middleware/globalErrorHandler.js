import { config } from "../config/config.js";

const globalErrorHandler = (err, _req, res, _next) => {
  const statusCode = err.statusCode || 500;
  const response = {
    errStack: config.get("NODE_ENVIRONMENT") === "development" ? err.stack : "",
    message: err.message || "Internal Server Error",
  };
  if (err.apiCode) response.code = err.apiCode;
  res.status(statusCode).json(response);
};

export default globalErrorHandler;
