// Development-only OpenAPI reference for implemented routes.
const ref = (name) => ({ $ref: "#/components/schemas/" + name });

const json = (schema) => ({ "application/json": { schema } });

const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
});

const envelope = (properties) =>
  object({
    success: { type: "boolean" },
    message: { type: "string" },
    ...properties,
  });

const response = (description, schema) => ({
  description,
  content: json(schema),
});

const text = { type: "string" };
const moneyNum = {
  type: "integer",
  format: "int64",
  description: "Integer paise, safe JSON number",
};
const amount = {
  ...moneyNum,
  minimum: 1,
  maximum: 100000000000,
  example: 1234,
};
const uuid = {
  type: "string",
  format: "uuid",
  pattern:
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
};
const date = { type: "string", format: "date-time" };
const type = { type: "string", enum: ["income", "expense"] };
const category = {
  type: "string",
  minLength: 1,
  maxLength: 50,
  example: "Food",
};
const description = { type: "string", maxLength: 500, nullable: true };
const label = { type: "string", minLength: 1, maxLength: 50 };
const labCategory = {
  type: "string",
  enum: ["Idempotency Lab", "Concurrency Lab", "Concurrency Lab Seed"],
};
const dataEnvelope = (properties) => envelope({ data: object(properties) });

const errorResponses = {
  400: response(
    "Invalid request, missing login cookie, insufficient balance or invalid state",
    ref("Error"),
  ),
  401: response(
    "Invalid, expired or unauthorized authentication token",
    ref("Error"),
  ),
  404: response(
    "Resource not found or not owned by the authenticated user",
    ref("Error"),
  ),
  409: response(
    "Money unit mismatch, idempotency conflict, lab lock unavailable, duplicate or plan limit",
    ref("Error"),
  ),
  429: response("Authenticated user rate limit exceeded", ref("Error")),
  500: response("Unexpected server/database failure", ref("Error")),
};
const moneyHeader = {
  name: "X-Vaultex-Money-Unit",
  in: "header",
  required: true,
  description:
    "Required on every monetary endpoint. Missing or mismatched returns 409 MONEY_UNIT_UPDATE_REQUIRED.",
  schema: { type: "string", enum: ["paise"] },
};
const pathId = (name) => ({
  name,
  in: "path",
  required: true,
  schema: uuid,
  description: "RFC UUIDv7 identifier",
});

const idempotencyHeader = {
  name: "X-Idempotency-Key",
  in: "header",
  required: true,
  schema: { type: "string", minLength: 1, maxLength: 255 },
  description: "Reuse the same key and validated payload for retries.",
};
const lockModeHeader = {
  name: "X-Lab-Lock-Mode",
  in: "header",
  required: false,
  schema: { type: "string", enum: ["wait", "nowait"], default: "wait" },
  description: "Only for Concurrency Lab create requests.",
};
const moneyHeaders = {
  "X-Vaultex-Money-Unit": { schema: { type: "string", enum: ["paise"] } },
};
const moneyResponse = (description, schema, extraHeaders = {}) => ({
  ...response(description, schema),
  headers: { ...moneyHeaders, ...extraHeaders },
});

const replayHeaders = {
  "Idempotency-Replay": { schema: { type: "string", enum: ["true"] } },
};
const noContent = {
  description: "Hard-deleted lab data; no response body",
  headers: moneyHeaders,
};
const moneyOperation = ({
  summary,
  tags = ["Transactions"],
  parameters = [],
  requestBody,
  responses,
  description,
}) => ({
  summary,
  tags,
  security: [{ cookieAuth: [] }],
  parameters: [moneyHeader, ...parameters],
  ...(description ? { description } : {}),
  ...(requestBody
    ? { requestBody: { required: true, content: json(requestBody) } }
    : {}),
  responses: { ...errorResponses, ...responses },
});

const txnPayload = object(
  { balanceId: uuid, amount, type, date, category, description },
  ["balanceId", "amount", "type", "date", "category"],
);
const txnResult = envelope({
  transactionID: uuid,
  transactionData: ref("Transaction"),
  balancePaise: moneyNum,
});
const editResult = envelope({
  transactionID: uuid,
  transactionData: ref("Transaction"),
});
const labPayload = object(
  { amount, type, date, category: labCategory, description },
  ["amount", "type", "date", "category"],
);
const labResult = dataEnvelope({
  transactionID: uuid,
  transactionData: ref("LabTransaction"),
  balancePaise: moneyNum,
});

export const openApiDocument = {
  openapi: "3.0.3",
  info: {
    title: "Vaultex API",
    version: "1.0.0",
    description:
      "Development-only reference. Authentication uses external auth-service cookie; wire amounts are integer paise.",
  },
  servers: [{ url: "/" }],
  tags: [
    "Health",
    "Users",
    "Balances",
    "Transactions",
    "Analytics",
    "Labs",
  ].map((name) => ({ name })),
  paths: {
    "/health": {
      get: {
        tags: ["Health"],
        summary: "Health and paise handshake",
        security: [],
        responses: {
          200: moneyResponse(
            "Application is running",
            object({
              message: { type: "string", example: "Ok" },
              moneyUnit: { type: "string", enum: ["paise"] },
            }),
          ),
        },
      },
    },
    "/api/users/check": {
      get: {
        tags: ["Users"],
        summary: "Check own shadow profile",
        security: [{ cookieAuth: [] }],
        responses: {
          ...errorResponses,
          200: response(
            "Profile status",
            envelope({
              exists: { type: "boolean" },
              user: { type: "object", nullable: true, allOf: [ref("User")] },
            }),
          ),
        },
      },
    },
    "/api/users/profile": {
      post: {
        tags: ["Users"],
        summary: "Create own shadow profile",
        security: [{ cookieAuth: [] }],
        requestBody: {
          required: true,
          content: json(object({ name: { type: "string", minLength: 1 } })),
        },
        responses: {
          ...errorResponses,
          201: response(
            "Created profile, Online balance and lab balance",
            envelope({ user: ref("User") }),
          ),
        },
      },
    },
    "/api/balances": {
      get: moneyOperation({
        tags: ["Balances"],
        summary: "List owned personal balances",
        responses: {
          200: moneyResponse(
            "Personal balances",
            dataEnvelope({
              balances: { type: "array", items: ref("Balance") },
            }),
          ),
        },
      }),
      post: moneyOperation({
        tags: ["Balances"],
        summary: "Create personal balance",
        description:
          "Free or missing plan: three personal balances total including Online. Lab balance is separate.",
        requestBody: object({ label }),
        responses: {
          201: moneyResponse(
            "Created",
            dataEnvelope({ balance: ref("Balance") }),
          ),
        },
      }),
    },
    "/api/transactions": {
      get: moneyOperation({
        summary: "List own active transactions",
        parameters: [
          { name: "type", in: "query", schema: type },
          { name: "category", in: "query", schema: text },
        ],
        responses: {
          200: moneyResponse(
            "Transactions",
            envelope({
              transactions: { type: "array", items: ref("Transaction") },
            }),
          ),
        },
      }),
      post: moneyOperation({
        summary: "Create a transaction on an owned balance",
        description:
          "Select and lock the owned personal balance with FOR UPDATE. The idempotency hash includes balanceId. Replays return the same transaction without another debit/credit; different payload or balance with same user-scoped key returns 409.",
        parameters: [idempotencyHeader],
        requestBody: txnPayload,
        responses: {
          201: moneyResponse("Created", txnResult),
          200: moneyResponse("Idempotent replay", txnResult, replayHeaders),
        },
      }),
    },
    "/api/transactions/{transactionId}": {
      patch: moneyOperation({
        summary: "Update an owned active transaction",
        description:
          "Only amount, category and description are mutable. The balance comes from the stored transaction and is locked; deleted or foreign transactions return 404.",
        parameters: [pathId("transactionId")],
        requestBody: {
          ...object({ amount, category, description }, []),
          minProperties: 1,
        },
        responses: { 200: moneyResponse("Updated", editResult) },
      }),
      delete: moneyOperation({
        summary: "Soft-delete an owned active transaction",
        description:
          "Lock its stored balance and reverse its amount atomically. Deleted or foreign transactions return 404.",
        parameters: [pathId("transactionId")],
        responses: { 200: moneyResponse("Deleted", envelope({})) },
      }),
    },
    "/api/analytics": {
      get: moneyOperation({
        tags: ["Analytics"],
        summary: "Own active personal transaction analytics",
        responses: {
          200: moneyResponse(
            "Analytics",
            envelope({
              totals: object({
                totalIncome: moneyNum,
                totalExpense: moneyNum,
                count: { type: "integer" },
              }),
              categoryBreakdown: {
                type: "array",
                items: object({ _id: text, netBalance: moneyNum }),
              },
            }),
          ),
        },
      }),
    },
    "/api/labs/balance": {
      get: moneyOperation({
        tags: ["Labs"],
        summary: "Read shared simulated lab balance",
        description:
          "Initially 1,000,000 paise; excluded from personal financial data.",
        responses: {
          200: moneyResponse(
            "Lab balance",
            dataEnvelope({ balancePaise: moneyNum }),
          ),
        },
      }),
    },
    "/api/labs/transactions": {
      post: moneyOperation({
        tags: ["Labs"],
        summary: "Create isolated lab transaction",
        description:
          "Same key and payload replays, changed payload returns IDEMPOTENCY_PAYLOAD_MISMATCH. NOWAIT may return LAB_LOCK_UNAVAILABLE on actual lock contention. Seed category income adds simulated funds.",
        parameters: [idempotencyHeader, lockModeHeader],
        requestBody: labPayload,
        responses: {
          201: moneyResponse("Created", labResult),
          200: moneyResponse("Idempotent replay", labResult, replayHeaders),
        },
      }),
      delete: moneyOperation({
        tags: ["Labs"],
        summary: "Hard-delete all owned lab transactions",
        description:
          "Reverses net simulated balance and removes lab idempotency history; repeat is successful.",
        responses: { 204: noContent },
      }),
    },
    "/api/labs/transactions/{labTransactionId}": {
      delete: moneyOperation({
        tags: ["Labs"],
        summary: "Hard-delete one owned lab transaction",
        parameters: [pathId("labTransactionId")],
        responses: { 204: noContent },
      }),
    },
  },
  components: {
    securitySchemes: {
      cookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "token",
        description:
          "HttpOnly RS256 token set by external auth service; authenticate separately.",
      },
    },
    schemas: {
      Error: {
        type: "object",
        properties: {
          message: text,
          error: text,
          code: text,
          errStack: text,
          success: { type: "boolean" },
        },
      },
      User: object({
        _id: text,
        name: text,
        role: text,
        plan: { ...text, nullable: true },
        createdAt: date,
        updatedAt: date,
      }),
      Balance: object({
        id: uuid,
        userId: text,
        key: text,
        label: text,
        balance: moneyNum,
      }),
      Transaction: object({
        _id: uuid,
        userId: text,
        balanceId: uuid,
        balance: text,
        categoryId: uuid,
        category,
        amount: moneyNum,
        type,
        date,
        description,
        idempotencyKey: text,
        deletedAt: { ...date, nullable: true },
        createdAt: date,
        updatedAt: date,
      }),
      LabTransaction: object({
        _id: uuid,
        userId: text,
        category: labCategory,
        amount: moneyNum,
        type,
        date,
        description,
        idempotencyKey: text,
      }),
    },
  },
};
