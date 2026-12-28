import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { config } from './src/config/config.js';
import globalErrorHandler from './src/middleware/globalErrorHandler.js';
import indexRouter from './src/routes/indexRouter.js';
import swaggerUi from 'swagger-ui-express';
import { openApiDocument } from './src/docs/openapi.js';
import { checkDatabaseConnection, connectToDatabase } from './src/config/postgres.js';

const app = express();
app.locals.shuttingDown = false;
const allowedOrigins = [config.get("AUTH_URL"), config.get("FRONTEND_URL")];
app.use(cors({
    origin: allowedOrigins,
    credentials: true,
    exposedHeaders: [
        'X-Vaultex-Money-Unit',
        'Idempotency-Replay',
        'RateLimit-Limit',
        'RateLimit-Remaining',
        'RateLimit-Reset',
        'RateLimit-Policy',
        'Retry-After',
    ],
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
}));

// server.close() stops fresh connections. Reject any newly dispatched
// request on a previously accepted keep-alive connection during draining.
app.use((_req, res, next) => {
    if (app.locals.shuttingDown) {
        return res.set("Connection", "close").set("Cache-Control", "no-store")
            .status(503).json({ message: "Service unavailable" });
    }
    next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use("/api", indexRouter);

// Never publish documentation or Swagger assets outside development.
if (config.get("NODE_ENVIRONMENT") === "development") {
    app.get("/api-docs/openapi.json", (_req, res) => res.json(openApiDocument));
    app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(openApiDocument, {
        swaggerOptions: { validatorUrl: null, persistAuthorization: false, withCredentials: true }
    }));
}

app.get("/health", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        await checkDatabaseConnection();
        if (!app.locals.shuttingDown) {
            return res.set("X-Vaultex-Money-Unit", "paise")
                .status(200).json({ message: "Ok", moneyUnit: "paise" });
        }
    } catch {
        // Do not expose database connection strings or internal error details.
    }
    return res.status(503).json({ message: "Service unavailable" });
});

app.use(globalErrorHandler)

export async function initializeApp() {
    await connectToDatabase();
    return app;
}

export default app;