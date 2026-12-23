import { config } from '../config/config.js';

const globalErrorHandler = (err, _req, res, _next) => { 
  const statusCode = err.statusCode || 500;
    res.status(statusCode).json({
        errStack: config.get("NODE_ENVIRONMENT") === 'development' ? err.stack : "",
        message: err.message || 'Internal Server Error',
        ...(err.code === 'LEGACY_IDEMPOTENCY_KEY' ? { code:err.code } : {})
    });
}


export default globalErrorHandler;
