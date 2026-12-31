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
    "Money unit mismatch, idempotency conflict, lab lock unavailable, duplicate, plan limit or dependent records prevent deletion",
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
    "Required on each balances, categories, personal transaction, suggested transaction, transfer, analytics and lab endpoint. Missing or mismatched returns 409 MONEY_UNIT_UPDATE_REQUIRED.",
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

const labOperation = ({ responses, ...operation }) =>
  moneyOperation({
    ...operation,
    responses: {
      429: moneyResponse(
        "Lab rate limit exceeded: 80 authenticated requests across lab routes per two-hour window, including failed attempts and replays. Code: LAB_RATE_LIMIT_EXCEEDED.",
        ref("Error"),
        {
          "Retry-After": {
            schema: { type: "integer", minimum: 0 },
            description: "Seconds until retry is allowed.",
          },
          "RateLimit-Limit": { schema: { type: "integer", example: 80 } },
          "RateLimit-Remaining": { schema: { type: "integer", minimum: 0 } },
          "RateLimit-Reset": { schema: { type: "integer", minimum: 0 } },
          "RateLimit-Policy": { schema: { type: "string", example: "80;w=7200" } },
        },
      ),
      ...responses,
    },
  });

const categorySelector = {
  ...uuid,
  description: "UUIDv7 of an owned category",
};
const legacyCategory = {
  ...category,
  description: "Legacy category text. Supply exactly one selector.",
};
const txnPayload = {
  ...object(
    {
      balanceId: uuid,
      amount,
      type,
      date,
      categoryId: categorySelector,
      category: legacyCategory,
      description,
      saveAsSuggested: { type: "boolean", default: false },
      occasionIds: { type: "array", maxItems: 100, items: uuid },
    },
    ["balanceId", "amount", "type", "date"],
  ),
  oneOf: [{ required: ["categoryId"] }, { required: ["category"] }],
};
const categoryResult = dataEnvelope({ category: ref("Category") });
const balanceResult = dataEnvelope({ balance: ref("Balance") });
const deletedSetting = {
  description: "Deleted; no response body",
  headers: moneyHeaders,
};
const txnResult = envelope({
  transactionID: uuid,
  transactionData: ref("Transaction"),
  balancePaise: moneyNum,
});
const suggestedFields = {
  balanceId: uuid, categoryId: uuid, type, defaultAmount: amount, description,
};
const suggestedPayload = {
  oneOf: [
    { ...object(suggestedFields, ["balanceId", "categoryId", "type", "defaultAmount"]), additionalProperties: false },
    { ...object({ transactionId: uuid }), additionalProperties: false },
  ],
};
const suggestedResult = dataEnvelope({ suggestedTransaction: ref("SuggestedTransaction") });
const suggestedOperation = (operation) => moneyOperation({
  tags: ["Suggested Transactions"], ...operation,
});

const occasionFields = {
  occasionName: { type: "string", minLength: 1, maxLength: 100 },
  happenedAt: { type: "string", description: "YYYY-MM-DD or ISO date-time with timezone" },
  description,
};
const occasionPayload = { ...object(occasionFields, ["occasionName", "happenedAt"]), additionalProperties: false };
const occasionResult = dataEnvelope({ occasion: ref("Occasion") });
const pageParams = [
  { in: "query", name: "limit", schema: { type: "integer", minimum: 1, maximum: 50, default: 20 } },
  { in: "query", name: "cursor", schema: uuid, description: "Pass nextCursor unchanged to fetch the next page." },
];
const pageFields = {
  nextCursor: { ...uuid, nullable: true },
  hasMore: { type: "boolean" },
};
const occasionOperation = (operation) => moneyOperation({ tags: ["Occasions"], ...operation });

const occasionDetail = dataEnvelope({ occasion: ref("Occasion"),
  transactions: { type: "array", items: ref("Transaction") }, ...pageFields });
const reimbursementFields = {
  balanceId: uuid, amount,
  source: { type: "string", minLength: 1, maxLength: 100 },
};
const expenseFields = { grossExpensePaise: moneyNum, totalReimbursedPaise: moneyNum, netExpensePaise: moneyNum };
const reimbursementResult = dataEnvelope({ reimbursement: ref("Reimbursement"), ...expenseFields });
const reimbursementOperation = (operation) => moneyOperation({ tags: ["Reimbursements"], ...operation });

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
    "Categories",
    "Transactions",
    "Suggested Transactions",
    "Occasions",
    "Reimbursements",
    "Transfers",
    "Analytics",
    "Labs",
  ].map((name) => ({ name })),
  paths: {
    "/health": {
      get: {
        tags: ["Health"],
        summary: "Database readiness and paise handshake",
        security: [],
        responses: {
          200: moneyResponse(
            "Application and PostgreSQL are ready",
            object({
              message: { type: "string", example: "Ok" },
              moneyUnit: { type: "string", enum: ["paise"] },
            }),
          ),
          503: response(
            "PostgreSQL is unavailable, the health check timed out or the application is draining",
            object({ message: { type: "string", example: "Service unavailable" } }),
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
            "Created profile and separate lab balance; no personal balance",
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
          "Free or missing plan: at most three personal balances. Lab balance is separate. Positive initialAmount is recorded atomically as an income transaction with the shared Initial Amount category; zero creates no transaction.",
        requestBody: object(
          {
            label,
            initialAmount: {
              ...moneyNum,
              minimum: 0,
              maximum: 100000000000,
              default: 0,
            },
          },
          ["label"],
        ),
        responses: {
          201: moneyResponse(
            "Created",
            dataEnvelope({ balance: ref("Balance") }),
          ),
        },
      }),
    },
    "/api/balances/{balanceId}": {
      patch: moneyOperation({
        tags: ["Balances"],
        summary: "Rename an owned personal balance",
        description: "Retains the UUID and updates labels shown in history.",
        parameters: [pathId("balanceId")],
        requestBody: object({ label }),
        responses: { 200: moneyResponse("Renamed", balanceResult) },
      }),
      delete: moneyOperation({
        tags: ["Balances"],
        summary: "Delete an unused personal balance",
        description:
          "Any active or soft-deleted transaction or other dependent row blocks deletion with 409; incoming/outgoing transfer history (including reversed movements) returns BALANCE_HAS_TRANSFERS.",
        parameters: [pathId("balanceId")],
        responses: { 204: deletedSetting },
      }),
    },
    "/api/categories": {
      get: moneyOperation({
        tags: ["Categories"],
        summary: "List owned categories",
        responses: {
          200: moneyResponse(
            "Categories",
            dataEnvelope({
              categories: { type: "array", items: ref("Category") },
            }),
          ),
        },
      }),
      post: moneyOperation({
        tags: ["Categories"],
        summary: "Create an owned category",
        description:
          "Same user-scoped key and label replays. Changed payload or duplicate label returns 409.",
        parameters: [idempotencyHeader],
        requestBody: object({ label }),
        responses: {
          201: moneyResponse("Created", categoryResult),
          200: moneyResponse(
            "Idempotent replay",
            categoryResult,
            replayHeaders,
          ),
        },
      }),
    },
    "/api/categories/{categoryId}": {
      patch: moneyOperation({
        tags: ["Categories"],
        summary: "Rename an owned category",
        description:
          "Retains category UUID and any initial-amount marker; history and analytics reflect new label.",
        parameters: [pathId("categoryId")],
        requestBody: object({ label }),
        responses: { 200: moneyResponse("Renamed", categoryResult) },
      }),
      delete: moneyOperation({
        tags: ["Categories"],
        summary: "Delete an unused category",
        description:
          "Any active or soft-deleted transaction or other dependent row blocks deletion with 409; incoming/outgoing transfer history (including reversed movements) returns BALANCE_HAS_TRANSFERS.",
        parameters: [pathId("categoryId")],
        responses: { 204: deletedSetting },
      }),
    },
    "/api/suggested-transactions": {
      get: suggestedOperation({
        summary: "List owned suggested transaction templates",
        responses: { 200: moneyResponse("Suggested transactions",
          dataEnvelope({ suggestedTransactions: { type: "array", items: ref("SuggestedTransaction") } })) },
      }),
      post: suggestedOperation({
        summary: "Create a suggested transaction template",
        description: "Maximum six per user. Supply owned balance/category fields or an owned active transaction ID. This creates a template, not a ledger entry. Idempotent replay returns the template; changed payload or limit reached is 409.",
        parameters: [idempotencyHeader],
        requestBody: suggestedPayload,
        responses: { 201: moneyResponse("Created", suggestedResult), 200: moneyResponse("Idempotent replay", suggestedResult, replayHeaders) },
      }),
    },
    "/api/suggested-transactions/{suggestedTransactionId}": {
      patch: suggestedOperation({
        summary: "Update an owned suggested transaction template",
        parameters: [pathId("suggestedTransactionId")],
        requestBody: { ...object(suggestedFields, []), additionalProperties: false, minProperties: 1 },
        responses: { 200: moneyResponse("Updated", suggestedResult) },
      }),
      delete: suggestedOperation({
        summary: "Delete an owned suggested transaction template",
        description: "Existing ledger entries are unaffected.",
        parameters: [pathId("suggestedTransactionId")],
        responses: { 204: deletedSetting },
      }),
    },
    "/api/suggested-transactions/{suggestedTransactionId}/use": {
      post: suggestedOperation({
        summary: "Record a new transaction using a suggested template",
        description: "Supply an optional integer paise amount, otherwise use the default. Records current server date/time; does not change the template. Same key and same template/amount selection replays even after template edits/deletion; different selection returns 409.",
        parameters: [pathId("suggestedTransactionId"), idempotencyHeader],
        requestBody: { ...object({ amount }, []), additionalProperties: false },
        responses: { 201: moneyResponse("Created", txnResult), 200: moneyResponse("Idempotent replay", txnResult, replayHeaders) },
      }),
    },
    "/api/occasions": {
      get: occasionOperation({
        summary: "List owned occasions with active transaction summaries",
        parameters: pageParams,
        responses: { 200: moneyResponse("Occasions",
          dataEnvelope({ occasions: { type: "array", items: ref("Occasion") }, ...pageFields })) },
      }),
      post: occasionOperation({
        summary: "Create an occasion",
        description: "No user limit. Same user/type/key and validated input replays; changed input or replay of a deleted occasion returns 409.",
        parameters: [idempotencyHeader], requestBody: occasionPayload,
        responses: { 201: moneyResponse("Created", occasionResult), 200: moneyResponse("Idempotent replay", occasionResult, replayHeaders) },
      }),
    },
    "/api/occasions/{occasionId}": {
      get: occasionOperation({
        summary: "Get an owned occasion and page of active linked transactions",
        description: "Summary counts and totals include all active linked transactions, not just this page.",
        parameters: [pathId("occasionId"), ...pageParams],
        responses: { 200: moneyResponse("Occasion", occasionDetail) },
      }),
      patch: occasionOperation({
        summary: "Update an owned occasion",
        parameters: [pathId("occasionId")],
        requestBody: { ...object(occasionFields, []), minProperties: 1, additionalProperties: false },
        responses: { 200: moneyResponse("Updated", occasionResult) },
      }),
      delete: occasionOperation({
        summary: "Delete an owned occasion and its membership links",
        description: "Ledger transactions and balances are not affected.",
        parameters: [pathId("occasionId")],
        responses: { 204: deletedSetting },
      }),
    },
    "/api/occasions/{occasionId}/available-transactions": {
      get: occasionOperation({
        summary: "Search eligible owned transactions not linked to this occasion",
        description: "Matches description, category and balance labels, excludes soft-deleted entries and existing links for this occasion only.",
        parameters: [pathId("occasionId"), ...pageParams,
          { in: "query", name: "query", schema: { type: "string", maxLength: 200 } }],
        responses: { 200: moneyResponse("Available transactions",
          dataEnvelope({ transactions: { type: "array", items: ref("Transaction") }, ...pageFields })) },
      }),
    },
    "/api/occasions/{occasionId}/entries": {
      post: occasionOperation({
        summary: "Link owned active transactions to an occasion",
        description: "Atomic batch, maximum 100 IDs per request but no total membership limit. Duplicate pairs are safely skipped; missing, foreign or deleted transaction rejects the entire batch.",
        parameters: [pathId("occasionId")],
        requestBody: { ...object({ transactionIds: { type: "array", minItems: 1, maxItems: 100, items: uuid } }), additionalProperties: false },
        responses: { 200: moneyResponse("Linked", dataEnvelope({ addedCount: { type: "integer" }, alreadyLinkedCount: { type: "integer" } })) },
      }),
    },
    "/api/occasions/{occasionId}/entries/{transactionId}": {
      delete: occasionOperation({
        summary: "Remove a transaction membership without deleting its ledger entry",
        parameters: [pathId("occasionId"), pathId("transactionId")],
        responses: { 204: deletedSetting },
      }),
    },
    "/api/transactions": {
      get: moneyOperation({
        summary: "List own active transactions",
        description: "Opt into cursor pagination with pagination=cursor for up to 20 newest-first transactions. Omit dates for the current calendar month in timeZone (UTC by default), or supply both valid inclusive dates. Search and ownership filters precede paging. Unpaginated legacy type/category callers retain the original contract.",
        parameters: [
          { name: "pagination", in: "query", schema: { type: "string", enum: ["cursor"] } },
          { name: "type", in: "query", schema: type },
          { name: "category", in: "query", schema: text, description: "Legacy unpaginated category text only" },
          { name: "startDate", in: "query", schema: { type: "string", format: "date" }, description: "Inclusive local calendar date; requires endDate and pagination=cursor" },
          { name: "endDate", in: "query", schema: { type: "string", format: "date" }, description: "Inclusive local calendar date; requires startDate and pagination=cursor" },
          { name: "timeZone", in: "query", schema: { type: "string", default: "UTC", maxLength: 100 }, description: "IANA time zone, e.g. Asia/Kolkata; paginated only" },
          { name: "balanceId", in: "query", schema: uuid, description: "Owned balance UUIDv7; paginated only" },
          { name: "categoryIds", in: "query", style: "form", explode: true, schema: { type: "array", maxItems: 100, items: uuid }, description: "Repeat parameter for ANY owned category; paginated only" },
          { name: "search", in: "query", schema: { type: "string", maxLength: 200 }, description: "Literal case-insensitive partial match against description or displayed category label; paginated only" },
          { name: "cursor", in: "query", schema: { type: "string", minLength: 1, maxLength: 512 }, description: "Returned opaque nextCursor; reuse all other filters; paginated only" },
        ],
        responses: {
          200: moneyResponse("Transactions", { oneOf: [
            { ...envelope({ transactions: { type: "array", items: ref("Transaction") } }), additionalProperties: false },
            envelope({
              transactions: { type: "array", maxItems: 20, items: ref("Transaction") },
              hasMore: { type: "boolean" },
              nextCursor: { type: "string", nullable: true },
            }),
          ] }),
        },
      }),
      post: moneyOperation({
        summary: "Create a transaction on an owned balance",
        description:
          "Select and lock the owned personal balance with FOR UPDATE. The idempotency hash includes balanceId and categoryId (or normalized legacy category text). Replays return the same transaction without another debit/credit; different payload or balance with same user-scoped key returns 409. Optional saveAsSuggested creates a template in the same transaction, with a six-template limit. Optional occasionIds links the newly created transaction to owned occasions atomically; order and duplicate IDs do not change its idempotency hash.",
        parameters: [idempotencyHeader],
        requestBody: txnPayload,
        responses: {
          201: moneyResponse("Created", txnResult),
          200: moneyResponse("Idempotent replay", txnResult, replayHeaders),
        },
      }),
    },
    "/api/transactions/{transactionId}/reimbursements": {
      get: reimbursementOperation({
        summary: "List active reimbursements for an owned expense",
        parameters: [pathId("transactionId")],
        responses: { 200: moneyResponse("Reimbursements", dataEnvelope({
          reimbursements: { type: "array", items: ref("Reimbursement") }, ...expenseFields,
        })) },
      }),
      post: reimbursementOperation({
        summary: "Record a reimbursement and credit its receiving balance",
        description: "Only an owned active expense and balance. Cumulative amount cannot exceed gross expense. Same key/payload replays without another credit; changed payload or replay of a deleted reimbursement returns 409.",
        parameters: [pathId("transactionId"),idempotencyHeader],
        requestBody: { ...object(reimbursementFields), additionalProperties: false },
        responses: { 201: moneyResponse("Created", reimbursementResult), 200: moneyResponse("Idempotent replay", reimbursementResult, replayHeaders) },
      }),
    },
    "/api/transactions/{transactionId}/reimbursements/{reimbursementId}": {
      patch: reimbursementOperation({
        summary: "Update amount, source and/or receiving balance",
        description: "Atomically adjust or move receiving credit, reject cumulative excess or insufficient reversal funds. Original expense association cannot change.",
        parameters: [pathId("transactionId"),pathId("reimbursementId")],
        requestBody: { ...object(reimbursementFields,[]), minProperties: 1, additionalProperties: false },
        responses: { 200: moneyResponse("Updated", reimbursementResult) },
      }),
      delete: reimbursementOperation({
        summary: "Soft-delete reimbursement and reverse its receiving credit",
        description: "Reject insufficient balance with 409; repeated deletion returns 404 and never debits again.",
        parameters: [pathId("transactionId"),pathId("reimbursementId")],
        responses: { 200: moneyResponse("Deleted",dataEnvelope(expenseFields)) },
      }),
    },
    "/api/transactions/{transactionId}": {
      patch: moneyOperation({
        summary: "Update an owned active transaction",
        description:
          "Only amount, categoryId (or legacy category text) and description are mutable. Category must belong to the authenticated user. The balance comes from the stored transaction and is locked; deleted or foreign transactions return 404. Reducing an expense below active reimbursements returns 409.",
        parameters: [pathId("transactionId")],
        requestBody: {
          ...object(
            {
              amount,
              categoryId: categorySelector,
              category: legacyCategory,
              description,
            },
            [],
          ),
          minProperties: 1,
          not: { required: ["categoryId", "category"] },
        },
        responses: { 200: moneyResponse("Updated", editResult) },
      }),
      delete: moneyOperation({
        summary: "Soft-delete an owned active transaction",
        description:
          "Lock its stored balance and reverse its amount atomically. Deleted or foreign transactions return 404; active reimbursements prevent expense deletion (409).",
        parameters: [pathId("transactionId")],
        responses: { 200: moneyResponse("Deleted", envelope({})) },
      }),
    },
    "/api/transfers": {
      get: moneyOperation({
        tags: ["Transfers"],
        summary: "List owned immutable transfers and reversals",
        description: "Newest-first cursor pagination, 20 entries per page. Optional balanceId filters either incoming or outgoing movements. Labels reflect current account names; reversal links are included without persisting a status. Transfers are excluded from ordinary income/expense analytics.",
        parameters: [
          { in: "query", name: "balanceId", schema: uuid },
          { in: "query", name: "cursor", schema: { type: "string", maxLength: 512 }, description: "Pass nextCursor unchanged with the same filter." },
        ],
        responses: { 200: moneyResponse("Transfer history", envelope({
          transfers: { type: "array", items: ref("Transfer") },
          hasMore: { type: "boolean" },
          nextCursor: { type: "string", nullable: true },
        })) },
      }),
      post: moneyOperation({
        tags: ["Transfers"],
        summary: "Transfer funds between two distinct owned personal balances",
        description: "Claim a user-scoped transfer idempotency key, lock both balances in ascending UUID order, check funds, debit/credit and record transfer in one database transaction. Replay returns the existing transfer even if the debit balance is now depleted. Different payload or reuse across reversal returns 409 IDEMPOTENCY_PAYLOAD_MISMATCH. Insufficient funds: 409 INSUFFICIENT_BALANCE. Foreign or missing balances: 404.",
        parameters: [idempotencyHeader],
        requestBody: { ...object({ sourceBalanceId: uuid, destinationBalanceId: uuid, amount }), additionalProperties: false },
        responses: {
          201: moneyResponse("Created", envelope({ transfer: ref("Transfer") })),
          200: moneyResponse("Idempotent replay", envelope({ transfer: ref("Transfer") }), replayHeaders),
        },
      }),
    },
    "/api/transfers/{transferId}/reverse": {
      post: moneyOperation({
        tags: ["Transfers"],
        summary: "Record a single full reversal of an owned original transfer",
        description: "Server derives opposite balance IDs and exact amount from the original; the original remains unchanged. A different request key on an already reversed original returns 409 TRANSFER_ALREADY_REVERSED; a reversal itself returns 409 TRANSFER_IS_REVERSAL. Insufficient funds returns 409 INSUFFICIENT_BALANCE. Same key replay is safe, changed key payload is 409 IDEMPOTENCY_PAYLOAD_MISMATCH. No edit/delete/partial reversal.",
        parameters: [pathId("transferId"), idempotencyHeader],
        requestBody: { ...object({}), additionalProperties: false },
        responses: {
          201: moneyResponse("Reversal created", envelope({ transfer: ref("Transfer") })),
          200: moneyResponse("Idempotent replay", envelope({ transfer: ref("Transfer") }), replayHeaders),
        },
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
                totalReimbursedPaise: moneyNum,
                netExpensePaise: moneyNum,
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
      get: labOperation({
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
      post: labOperation({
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
      delete: labOperation({
        tags: ["Labs"],
        summary: "Hard-delete all owned lab transactions",
        description:
          "Reverses net simulated balance and removes lab idempotency history; repeat is successful.",
        responses: { 204: noContent },
      }),
    },
    "/api/labs/transactions/{labTransactionId}": {
      delete: labOperation({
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
      Category: object({
        id: uuid,
        userId: text,
        key: text,
        label: text,
        isInitialAmount: { type: "boolean" },
      }),
      Transfer: object({
        _id: uuid, sourceBalanceId: uuid, destinationBalanceId: uuid,
        sourceBalance: text, destinationBalance: text, amount: moneyNum,
        createdAt: date, updatedAt: date,
        reversalOfTransferId: { ...uuid, nullable: true },
        reversedByTransferId: { ...uuid, nullable: true },
      }),
      Reimbursement: object({
        _id: uuid, transactionId: uuid, balanceId: uuid, amount: moneyNum, source: text,
        balance: text, createdAt: date, updatedAt: date, deletedAt: { ...date, nullable: true },
      }),
      Occasion: object({
        _id: uuid, occasionName: text, happenedAt: date, description,
        createdAt: date, updatedAt: date, transactionCount: { type: "integer" },
        totalExpensePaise: moneyNum, totalIncomePaise: moneyNum,
        totalReimbursedPaise: moneyNum, netExpensePaise: moneyNum,
      }),
      SuggestedTransaction: object({
        _id: uuid,
        balanceId: uuid,
        categoryId: uuid,
        type,
        defaultAmount: moneyNum,
        description,
        createdAt: date,
        updatedAt: date,
      }),
      Transaction: object({
        _id: uuid,
        userId: text,
        balanceId: uuid,
        balance: text,
        categoryId: uuid,
        category,
        amount: moneyNum,
        ...expenseFields,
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
