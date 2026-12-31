# Vaultex — API Contract (v1, PostgreSQL branch)

**Breaking monetary-unit change:** all request, response, balance, totals and category-breakdown amount values are integer paise (JSON numbers, safe integer only). ₹12.34 = 1234 paise. Frontend sends 1234 and displays 1234 / 100 INR. Require request header X-Vaultex-Money-Unit: paise on every /transactions, /analytics, /balances, /categories, /transfers and /labs request. Old or mismatched clients receive 409 MONEY_UNIT_UPDATE_REQUIRED before persistence. Successful monetary responses carry the same header, exposed via CORS. A healthy GET /health returns moneyUnit: paise and the header for no-store preflight; a database outage or shutdown returns 503. A new frontend must not write to a legacy backend lacking the marker. Reject fractional amounts in paise; no implicit rounding or coercion. Transaction IDs are RFC UUIDv7 strings. The migration imports users only, not transactions.

Use this document to build and integrate a React frontend against the evolved backend.

**Design rationale:** see [`decision.md`](./decision.md) for architecture and breaking-change notes.

**Base URL:** `{API_ORIGIN}/api`  
**Health (no `/api` prefix):** `{API_ORIGIN}/health`

All authenticated requests must send cookies:

```js
fetch(url, { credentials: "include" })
// axios: withCredentials: true
```

---

## Table of contents

1. [Auth model](#1-auth-model)
2. [Shared response shapes](#2-shared-response-shapes)
3. [Shared status codes / cross-cutting errors](#3-shared-status-codes--cross-cutting-errors)
4. [Frontend onboarding sequence](#4-frontend-onboarding-sequence)
5. [Health](#5-health)
6. [Users](#6-users)
7. [Transactions](#7-transactions)
8. [Analytics](#8-analytics)
9. [Frontend handling checklist](#9-frontend-handling-checklist)

---

## 1. Auth model

Authentication is handled by an **external auth service**. This backend only verifies the JWT.

| Detail | Value |
|---|---|
| Cookie name | `token` (HttpOnly) |
| Access in backend | `req.cookies.token` |
| Algorithm | `RS256` |
| Issuer | `auth-service` |
| JWKS | `https://authentication.lakshaymahajan.com/.well-known/jwks.json` |
| Identity claim | `sub` — opaque string from the auth service (not a generated transaction UUID) |
| Extra claim | `userInfo.userEmail` |
| Mapped to request | `req.user = { userId: sub, email: userInfo.userEmail }` |

### Rules for frontend

- Login / logout / password flows happen on the **auth service**, not this API.
- After login, the auth service sets the `token` cookie.
- This API uses `sub` as the shadow user `_id` and as `Transaction.userId` (both stored as **strings**).
- There are **no login, signup, or logout routes** on this backend.

### Development auth bypass (`BYPASS_AUTH`)

When `NODE_ENV=development` and `BYPASS_AUTH=true`, JWT verification is skipped and every protected request is treated as:

```js
req.user = { userId: "dev-bypass-user" }
```

- Only works in development; ignored outside it.
- Use this for local API/labs work without the auth service cookie.
- Create a shadow profile for `dev-bypass-user` (via `POST /api/users/profile`) before exercising transaction routes.

### Auth errors (apply to every protected route)

Protected routes: `/api/users/*`, `/api/transactions/*`, `/api/analytics`, `/api/balances/*`, `/api/categories/*`, `/api/labs/*`.

#### Missing cookie

**Status:** `400`

```json
{
  "success": true,
  "message": "No Token is provided"
}
```

> Note: status is `400`, but body still has `"success": true` (current backend behaviour). Frontend should treat **HTTP status**, not `success`, as the source of truth for auth failures.

#### Expired token

**Status:** `401`

```json
{
  "message": "Token has expired, please login again",
  "errStack": ""
}
```

#### Invalid token / bad signature / wrong issuer / malformed JWT

**Status:** `401`

```json
{
  "message": "Invalid token, please login again",
  "errStack": ""
}
```

#### Token valid but missing `sub`

**Status:** `401`

```json
{
  "message": "You're unauthorized to access this resource",
  "errStack": ""
}
```

#### Auth / JWKS internal failure

**Status:** `500`

```json
{
  "message": "Internal server error",
  "errStack": ""
}
```

**Frontend action for `400` (no token) / `401`:** redirect user to auth-service login.

---

## 2. Shared response shapes

### Success (most endpoints)

Built by `returnResponse`. Fields from the handler are merged at the **top level** (not nested under `data`).

```json
{
  "success": true,
  "message": "Human-readable success message",
  "...endpointSpecificFields": "..."
}
```

### Error (global error handler)

```json
{
  "message": "Human-readable error message",
  "errStack": "stack trace string in development, empty string in production"
}
```

There is **no** `success: false` field on error responses from the global handler.

### Exception: invalid UUIDv7 transaction ID on PATCH/DELETE

`validateTransactionId` returns a different shape (not the global handler):

```json
{
  "error": "Invalid Input"
}
```

Frontend should handle both `{ message }` and `{ error }` error bodies.

---

## 3. Shared status codes / cross-cutting errors

| Status | When | Typical message |
|---|---|---|
| `400` | Missing auth cookie | `No Token is provided` |
| `400` | Validation / business rule | endpoint-specific |
| `401` | Bad / expired JWT | see Auth errors |
| `403` | Not owner of resource | `You're unauthorized to perform this action` |
| `404` | Resource not found | `Transaction not found` |
| `409` | Concurrent write lock | `Please wait some moments before trying again.` |
| `409` | Shadow profile already exists | `User profile already exists` |
| `429` | Rate limit exceeded | `Too many requests. Please try again later.` |
| `500` | Unexpected / DB failure | `Internal Server Error` or wrapped DB message |

### Rate limiting

- General routes (`/users`, `/transactions`, `/analytics`, `/balances`, `/categories`): **100 successful requests / 15 minutes** per authenticated user.
- Lab routes (`/api/labs/*`): a separate **80 authenticated requests / two-hour fixed window** per user, shared across both labs and all lab methods. Failed requests and replays count.
- The lab limiter returns HTTP 429 with code `LAB_RATE_LIMIT_EXCEEDED`, rate-limit headers, and `Retry-After` (seconds).
- Both limiters use process-local memory; counters reset on restart and are not shared across replicas. Use a shared store if deploying multiple instances. The client-side run limits remain a UX safeguard.

**Status:** `429`

```json
{
  "message": "Too many requests. Please try again later.",
  "errStack": ""
}
```

**Frontend action:** show retry-later UI; optionally read `RateLimit-Reset`.

### Personal balance row locks

POST, PATCH and DELETE of normal transactions use PostgreSQL `SELECT ... FOR UPDATE` on the owned balance row, inside the database transaction. Competing writes to the same balance wait; writes to different balances can proceed independently unless they contend for a shared category or idempotency key. There is no per-user in-memory lock or fast-rejection mode.

Create validates the requested balance ownership; edit/delete derive the balance from the existing transaction and re-read the active transaction after locking. The create key is unique by user, operation type and key, and its server-side payload hash includes the selected balance UUID and category UUID (or normalized legacy text). Identical retries return the existing record; changing the payload or balance with the same key returns 409. Failed writes roll back the idempotency record and all balance effects. Lab lock selection is separate.

---

## 4. Frontend onboarding sequence

```
1. User authenticates via auth service → cookie `token` is set
2. GET /api/users/check
3. If exists === false → POST /api/users/profile  (required body: `{ "name": "..." }`)
4. Load app data in parallel:
     - GET /api/balances
     - GET /api/categories
     - GET /api/analytics
     - GET /api/transactions
   If no balances exist, configure one in Settings before creating a transaction.
5. Mutating flows:
     - create with X-Idempotency-Key
     - update / delete with ownership (always current user)
```

---

## 5. Health

### `GET /health`

Unauthenticated. Not under `/api`. Checks PostgreSQL using `SELECT 1` with a 2-second deadline and returns `Cache-Control: no-store`. A successful response also includes the existing `X-Vaultex-Money-Unit: paise` header.

#### Success `200`

```json
{
  "message": "Ok",
  "moneyUnit": "paise"
}
```

No `success` field.

#### Unavailable `503`

```json
{"message":"Service unavailable"}
```

Returned on database connection/query failure, timeout, or server draining. Does not include database errors or connection details.

---

## 6. Users

Shadow profile only. Credentials live in the auth service.

### 6.1 `GET /api/users/check`

Check whether the authenticated user already has a shadow profile.

| Item | Value |
|---|---|
| Auth | Required (`token` cookie) |
| Rate limited | Yes |
| Request body | None |
| Query params | None |

#### Success `200` — profile exists

```json
{
  "success": true,
  "message": "User existence checked successfully",
  "exists": true,
  "user": {
    "_id": "auth_user_01",
    "name": "Alex",
    "role": "user",
    "plan": "free",
    "createdAt": "2026-07-23T00:00:00.000Z",
    "updatedAt": "2026-07-23T00:00:00.000Z"
  }
}
```

#### Success `200` — profile does not exist

```json
{
  "success": true,
  "message": "User existence checked successfully",
  "exists": false,
  "user": null
}
```

#### Failures

| Status | Body `message` / notes | Frontend action |
|---|---|---|
| `400` | `No Token is provided` | Send to login |
| `401` | Auth errors above | Send to login |
| `429` | Rate limited | Retry later |
| `500` | DB / internal | Generic error toast |

---

### 6.2 `POST /api/users/profile`

Create the shadow user profile for the authenticated user. New profiles receive only the separate lab balance; no personal balance is created automatically. Existing and imported balances are preserved.

| Item | Value |
|---|---|
| Auth | Required |
| Rate limited | Yes |
| Content-Type | `application/json` |

#### Request body

```json
{
  "name": "Alex"
}
```

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | `string` | **Yes** | Trimmed, min length 1. Must be present in the request body. |

**Not accepted from client (server defaults):**

| Field | Default |
|---|---|
| `_id` | JWT `sub` (opaque string) |
| `role` | `"user"` |
| `plan` | `"free"` |

#### Success `201`

```json
{
  "success": true,
  "message": "User profile created successfully",
  "user": {
    "_id": "auth_user_01",
    "name": "Alex",
    "role": "user",
    "plan": "free",
    "createdAt": "2026-07-23T00:00:00.000Z",
    "updatedAt": "2026-07-23T00:00:00.000Z"
  }
}
```

Every created profile includes `name` (validated at the API layer and required in the database schema).

#### Failures

| Status | Body | When | Frontend action |
|---|---|---|---|
| `400` | `{ "message": "Invalid data", "errStack": "" }` | `name` missing, empty, or invalid (Zod) | Collect and send a non-empty name before calling this endpoint |
| `400` | `{ "message": "Name is required", "errStack": "" }` | Service-layer guard (defense in depth) | Same as above — always send `name` |
| `400` / `401` | Auth errors | Missing/invalid cookie | Login |
| `409` | `{ "message": "User profile already exists", "errStack": "" }` | Profile already created | Treat as success; continue to app (or re-call `/users/check`) |
| `429` | Rate limited | Too many calls | Retry later |
| `500` | DB / internal | Unexpected | Error toast |

---

## 7. Transactions

All transaction endpoints are scoped to the authenticated user. Transactions return the actual balanceId and balance label, categoryId and normalized category label. Category filters use lowercase trimmed keys. New personal transactions require the UUIDv7 of an owned balance and owned category from GET /api/balances and GET /api/categories. Legacy category text is still accepted, but do not send it alongside categoryId. Soft-deleted rows (`deletedAt != null`) are excluded from list/analytics.

### Transaction object shape

```json
{
  "_id": "0190caa5-b680-7d7c-8d5e-4b3c2a190001",
  "amount": 1500,
  "type": "income",
  "date": "2024-01-15T00:00:00.000Z",
  "categoryId": "0190caa5-b680-7d7c-8d5e-4b3c2a190003",
  "description": "Monthly salary deposit",
  "userId": "auth_user_01",
  "idempotencyKey": "8f3c2a1b-4d5e-6f70-8192-a3b4c5d6e7f8",
  "deletedAt": null,
  "createdAt": "2026-07-23T00:00:00.000Z",
  "updatedAt": "2026-07-23T00:00:00.000Z"
}
```

| Field | Notes |
|---|---|
| `type` | `"income"` \| `"expense"` — immutable after create |
| `date` | Immutable after create |
| `deletedAt` | `null` when active; ISO date when soft-deleted |
| `idempotencyKey` | Set only on create; unique per user and operation type (transaction); reuse with different validated payload returns 409 |

---

### 7.1 `GET /api/transactions`

List the current user's active personal transactions (no lab/soft-deleted rows).

**Paginated contract (opt in for new clients):** set `pagination=cursor`. Up to 20 records are returned, sorted by immutable transaction `date DESC, id DESC`. A 21st matching row determines `hasMore`; use the returned opaque `nextCursor` with unchanged filters. Missing dates mean the current month in the requested time zone (UTC if omitted). Without pagination opt-in, existing type/category consumers retain full unpaginated results and shape, including legacy dashboard/occasion/PWA tabs during rollout.

| Paginated parameter | Rules |
|---|---|
| `pagination` | Required value `cursor` |
| `startDate`, `endDate` | Both or neither, YYYY-MM-DD valid calendar days (leap years respected); start <= end; both inclusive in the selected time zone. |
| `timeZone` | IANA timezone (e.g. Asia/Kolkata, America/New_York); UTC default. DST-safe half-open SQL interval. |
| `balanceId` | Optional owned UUIDv7 (omit to include all balances); missing/foreign returns 404. |
| `type` | income or expense; omit for both. |
| `categoryIds` | Optional repeated UUIDv7 query parameter, ANY selected owned category (max 100); missing/foreign returns 404. |
| `search` | Optional trimmed text up to 200 chars; case-insensitive literal substring in description or displayed category label (no separate transaction title column). |
| `cursor` | Optional opaque `nextCursor` from previous response. A malformed cursor or changing filters/owner returns 400; reset cursor after changing filters. |

Example: `GET /api/transactions?pagination=cursor&startDate=2024-02-01&endDate=2024-02-29&timeZone=Asia%2FKolkata&type=expense&categoryIds=<uuid>&categoryIds=<uuid>&search=metro`

Response: `{ "success": true, "message": "Transactions fetched successfully", "transactions": [...], "hasMore": true, "nextCursor": "opaque-token" }`. The final/empty page returns `hasMore:false,nextCursor:null`; no total count. Paginated responses carry `Cache-Control: no-store`. Cursors preserve PostgreSQL microsecond precision even though JSON timestamps use milliseconds. Each request re-checks access, and the boundary does not depend on the original transaction still existing.

Run migration `0005_transaction_pagination_indexes.sql` using `npm run db:migrate` before deploying. Two additive partial indexes support the owner/date and owner/balance/date keyset scans; prior indexes remain. Roll out backend first, then the frontend which explicitly opts in. Existing clients remain unpaginated; roll back frontend before backend. The current analytics and full-list APIs are unchanged.

| Item | Value |
|---|---|
| Auth | Required |
| Rate limited | Yes |

#### Legacy query parameters (without pagination)

| Param | Type | Required | Rules |
|---|---|---|---|
| `type` | `"income"` \| `"expense"` | No | Exact enum |
| `category` | `string` | No | Trimmed, min length 1 |

Examples:

```
GET /api/transactions
GET /api/transactions?type=expense
GET /api/transactions?category=Food
GET /api/transactions?type=income&category=Salary
```

#### Success `200`

```json
{
  "success": true,
  "message": "Transactions fetched successfully",
  "transactions": [
    {
      "_id": "0190caa5-b680-7d7c-8d5e-4b3c2a190001",
      "amount": 1500,
      "type": "income",
      "date": "2024-01-15T00:00:00.000Z",
      "category": "Salary",
      "description": "Monthly salary deposit",
      "userId": "auth_user_01",
      "idempotencyKey": "8f3c2a1b-4d5e-6f70-8192-a3b4c5d6e7f8",
      "deletedAt": null,
      "createdAt": "2026-07-23T00:00:00.000Z",
      "updatedAt": "2026-07-23T00:00:00.000Z"
    }
  ]
}
```

Empty list is still success:

```json
{
  "success": true,
  "message": "Transactions fetched successfully",
  "transactions": []
}
```

#### Failures

| Status | Body | When | Frontend action |
|---|---|---|---|
| `400` | `{ "message": "Invalid query parameters", "errStack": "" }` | Bad `type` / empty `category` / unknown invalid query shape | Fix filters |
| `400` / `401` | Auth errors | Cookie issues | Login |
| `429` | Rate limited | Too many calls | Retry later |
| `500` | e.g. `Failed to fetch transactions` | DB failure | Error toast |

---

### 7.2 `POST /api/transactions`

Create a transaction. **Idempotent.**

| Item | Value |
|---|---|
| Auth | Required |
| Rate limited | Yes |
| Lock check | Yes (wait for owned balance row lock) |
| Content-Type | `application/json` |

#### Headers

| Header | Required | Rules |
|---|---|---|
| `X-Idempotency-Key` | **Yes** | Non-empty trimmed string. Generate once per create attempt (UUID recommended). Reuse on retries of the **same** create. |

#### Request body

```json
{
  "balanceId": "0190caa5-b680-7d7c-8d5e-4b3c2a190002",
  "amount": 1500,
  "type": "income",
  "date": "2024-01-15",
  "category": "Salary",
  "description": "Monthly salary deposit"
}
```

| Field | Type | Required | Rules |
|---|---|---|---|
| `balanceId` | UUIDv7 string | Yes | ID of a personal balance belonging to the authenticated user |
| `amount` | `number` | Yes | Positive integer paise, max `100000000000`; strings and fractional paise rejected |
| `type` | `string` | Yes | `"income"` or `"expense"` only |
| `date` | ISO date string | Yes | Coerced to `Date`; **cannot be in the future** |
| `categoryId` | UUIDv7 | Yes unless legacy category supplied | Owned category ID; part of the idempotency hash |
| `category` | `string` | Legacy only | Trimmed, 1–50 chars; only one selector allowed |
| `description` | `string` | **No** | Optional. Omit, `null`, or `""` are treated as absent. When provided: trimmed, 1–500 chars |

#### Success `201` — fresh create

```json
{
  "success": true,
  "message": "Transaction created successfully",
  "transactionID": "0190caa5-b680-7d7c-8d5e-4b3c2a190001",
  "balancePaise": 1500,
  "transactionData": {
    "balanceId": "0190caa5-b680-7d7c-8d5e-4b3c2a190002",
    "balance": "Online",
    "_id": "0190caa5-b680-7d7c-8d5e-4b3c2a190001",
    "amount": 1500,
    "type": "income",
    "date": "2024-01-15T00:00:00.000Z",
    "category": "Salary",
    "description": "Monthly salary deposit",
    "userId": "auth_user_01",
    "idempotencyKey": "8f3c2a1b-4d5e-6f70-8192-a3b4c5d6e7f8",
    "deletedAt": null,
    "createdAt": "2026-07-23T00:00:00.000Z",
    "updatedAt": "2026-07-23T00:00:00.000Z"
  }
}
```

No `Idempotency-Replay` header on fresh create.

#### Success `200` — idempotent replay

Returned when the same `X-Idempotency-Key` was already committed (lookup hit or concurrent duplicate-key race).

**Response header:**

```
Idempotency-Replay: true
```

**Body:**

```json
{
  "success": true,
  "message": "This transaction has already been processed",
  "transactionID": "0190caa5-b680-7d7c-8d5e-4b3c2a190001",
  "balancePaise": 1500,
  "transactionData": { }
}
```

(Race-path message may be `"This transaction has already been processed"` as above.)

**Frontend action:** treat as success. Do **not** create again. Prefer checking the `Idempotency-Replay` header; also accept `200` + existing `transactionID` as success.

#### Failures

| Status | Body | When | Frontend action |
|---|---|---|---|
| `400` | `{ "message": "Missing or invalid x-idempotency-key header", "errStack": "" }` | Header missing/empty | Always send a key |
| `400` | `{ "message": "Invalid data", "errStack": "" }` | Body fails Zod rules | Show field validation errors client-side using the rules table |
| `400` | `{ "message": "Insufficient balance for this expense transaction", "errStack": "" }` | Expense larger than current balance | Show insufficient funds; allow user to add income or reduce amount. **Same idempotency key can be reused** after fixing (failed creates are not persisted as success) |
| `400` / `401` | Auth errors | Cookie issues | Login |
| `400` | Missing or invalid balance ID | Missing/malformed UUIDv7 | Select a valid balance |
| `404` | Balance not found | No owned balance matches the ID | Refresh balances |
| `409` | Idempotency key reused with different input | Existing key but changed payload (including balance ID) | Use a new key only for a new user intent |
| `429` | Rate limited | Too many calls | Retry later with **same** key if create not confirmed |
| `500` | e.g. `Failed to record the transaction` / `Failed to check idempotency key` | Unexpected | If uncertain whether create succeeded, retry with **same** key |

#### Idempotency rules for frontend

1. Generate a new key only for a **new user intent** to create.
2. On network timeout / `5xx` / unknown outcome → retry with the **same** key.
3. On validation / insufficient funds → you may reuse the same key after the user fixes input (failure was not stored as a successful transaction).
4. On `Idempotency-Replay: true` → stop retrying; show success.

---

### 7.3 `PATCH /api/transactions/:transactionId`

Update a transaction owned by the authenticated user.

| Item | Value |
|---|---|
| Auth | Required |
| Rate limited | Yes |
| Ownership | Required (must own the row) |
| Lock check | Yes |
| Content-Type | `application/json` |

#### Path params

| Param | Type | Required | Rules |
|---|---|---|---|
| `transactionId` | UUIDv7 transaction ID string | Yes | Valid UUIDv7 format |

#### Request body

All fields optional, but **at least one mutable field** must be present after validation.

```json
{
  "amount": 2000,
  "categoryId": "0190caa5-b680-7d7c-8d5e-4b3c2a190003",
  "description": "Updated description"
}
```

| Field | Mutable | Rules |
|---|---|---|
| `amount` | Yes | Same as create: `> 0`, max `100000000000` |
| `categoryId` | Yes | Owned UUIDv7; preferred |
| `category` | Legacy only | Trimmed, 1–50 chars; mutually exclusive with categoryId |
| `description` | Yes | Optional field. When provided: trimmed, 1–500 chars. Omit / `null` / `""` are ignored (no update) |
| `type` | **No** | Rejected by schema → `400 Invalid data` |
| `date` | **No** | Immutable |
| `balanceId` | **No** | Immutable; derived from the stored transaction |

#### Success `200`

```json
{
  "success": true,
  "message": "Transaction updated successfully",
  "transactionID": "0190caa5-b680-7d7c-8d5e-4b3c2a190001",
  "transactionData": {
    "_id": "0190caa5-b680-7d7c-8d5e-4b3c2a190001",
    "amount": 2000,
    "type": "income",
    "date": "2024-01-15T00:00:00.000Z",
    "category": "Freelance",
    "description": "Updated description",
    "userId": "auth_user_01",
    "idempotencyKey": "8f3c2a1b-4d5e-6f70-8192-a3b4c5d6e7f8",
    "deletedAt": null,
    "createdAt": "2026-07-23T00:00:00.000Z",
    "updatedAt": "2026-07-23T01:00:00.000Z"
  }
}
```

#### Failures

| Status | Body | When | Frontend action |
|---|---|---|---|
| `400` | `{ "error": "Invalid Input" }` | `transactionId` not a valid UUIDv7 | Fix route param / navigation |
| `400` | `{ "message": "Missing transaction ID", "errStack": "" }` | Param missing | Should not happen via normal routing |
| `400` | `{ "message": "Invalid data", "errStack": "" }` | Body fails Zod (incl. sending `type`/`date`) | Fix form |
| `400` | `{ "message": "No valid fields provided for update", "errStack": "" }` | Empty / no allowed fields | Require at least one editable field |
| `400` / `401` | Auth errors | Cookie issues | Login |
| `403` | `{ "message": "You're unauthorized to perform this action", "errStack": "" }` | Not the owner | Show forbidden; refresh list |
| `404` | `{ "message": "Transaction not found", "errStack": "" }` | Unknown id | Remove from UI / refresh |
| `429` | Rate limited | Too many calls | Retry later |
| `500` | e.g. `Failed to update the transaction record` | Unexpected | Error toast |

---

### 7.4 `DELETE /api/transactions/:transactionId`

Soft-delete a transaction (`deletedAt` set to now). Never hard-deletes.

| Item | Value |
|---|---|
| Auth | Required |
| Rate limited | Yes |
| Ownership | Required |
| Lock check | Yes |
| Request body | None |

#### Path params

| Param | Type | Required |
|---|---|---|
| `transactionId` | UUIDv7 transaction ID string | Yes |

#### Success `200`

```json
{
  "success": true,
  "message": "Transaction deleted successfully"
}
```

No transaction payload is returned.

#### Failures

| Status | Body | When | Frontend action |
|---|---|---|---|
| `400` | `{ "error": "Invalid Input" }` | Invalid UUIDv7 transaction ID | Fix param |
| `400` | `{ "message": "Missing transaction ID", "errStack": "" }` | Missing param | Should not happen |
| `400` | `{ "message": "This transaction has already been deleted", "errStack": "" }` | Already soft-deleted | Treat as deleted; refresh list |
| `400` / `401` | Auth errors | Cookie issues | Login |
| `403` | Not owner | Forbidden | Refresh list |
| `404` | Not found | Unknown id | Refresh list |
| `429` | Rate limited | Too many calls | Retry later |
| `500` | e.g. `Failed to delete the transaction record` | Unexpected | Error toast |

---

### 7.5 Lab APIs

Lab data is isolated from personal balances, transaction history, and analytics. Every route is scoped to the authenticated user and requires `X-Vaultex-Money-Unit: paise`. Lab transaction amounts are integer paise. There is intentionally no lab transaction-list endpoint. The separate server-side quota is 80 authenticated requests per two hours (including reads, deletes, invalid attempts, replays and lock/funds conflicts); the 81st request returns 429 with `Retry-After`. General API quota is unaffected.

#### `GET /api/labs/balance`

Returns the authenticated user's shared lab balance in `data.balancePaise`. New users start with 1,000,000 paise (₹10,000). The Idempotency Lab and Concurrency Lab use this same balance.

#### `POST /api/labs/transactions`

Creates a lab transaction and adjusts the lab balance atomically.

**Headers**

| Header | Required | Rules |
|---|---|---|
| `X-Idempotency-Key` | Yes | Reuse for retries of the same request. Scoped to this user. |
| `X-Lab-Lock-Mode` | No | `wait` (default) or `nowait`; accepted only for category `Concurrency Lab`. |

**Body**

```json
{
  "amount": 12500,
  "type": "expense",
  "date": "2026-01-20T12:00:00.000Z",
  "category": "Concurrency Lab",
  "description": "Concurrent purchase"
}
```

`category` must be `Idempotency Lab`, `Concurrency Lab`, or `Concurrency Lab Seed`. A `Concurrency Lab Seed` income transaction adds simulated funds to the shared lab balance. It does not create or modify a personal balance.

**Outcomes**

- `201`: new transaction; `data` includes `transactionID`, `transactionData`, and `balancePaise`.
- `200` with `Idempotency-Replay: true`: same user, key, and payload were already committed. The existing transaction is returned without a second balance update.
- `409` with code `IDEMPOTENCY_PAYLOAD_MISMATCH`: the key was already used with a different payload. The balance is unchanged.
- With `X-Lab-Lock-Mode: wait`, competing requests wait for the lab-balance row lock (the default).
- With `X-Lab-Lock-Mode: nowait`, a locked balance returns `409` with code `LAB_LOCK_UNAVAILABLE`. This is distinct from an idempotency conflict.
- Invalid lock modes, or using this header for another lab category, return `400`.

The payload hash is generated server-side from validated amount, type, date, category, and description. The unique `(user_id, idempotency_key)` constraint and row lock make concurrent retries safe.

#### `DELETE /api/labs/transactions/{labTransactionId}`

Hard-deletes one lab transaction belonging to the authenticated user, reverses its effect on the lab balance, and removes its idempotency history in the same database transaction. A transaction owned by another user is not exposed.

#### `DELETE /api/labs/transactions`

Hard-deletes all lab transactions for the authenticated user and reverses their net balance effect atomically. The response contains `data.deletedCount` and `data.balancePaise`. Repeating the request when there are no lab transactions succeeds with a count of zero. Personal transactions are never affected.

### 7.6 Personal balances

Personal balances and categories are managed in Settings. The money-unit header is required for every settings request.

| Method | Path | Body | Successful response |
|---|---|---|---|
| GET | `/api/balances` | — | 200, `data.balances` array (empty for a new profile) |
| POST | `/api/balances` | `{ "label": "Travel", "initialAmount": 12500 }` | 201, `data.balance` |
| PATCH | `/api/balances/{balanceId}` | `{ "label": "Holiday fund" }` | 200, `data.balance` |
| DELETE | `/api/balances/{balanceId}` | — | 204 No Content |

Amounts are integer paise. Initial amount defaults to 0 and may range from 0 to 100000000000 paise. A positive initial amount creates an income transaction on the new balance with the shared per-user **Initial Amount** category, linked by ID. This category is created only when needed, and its stable marker ensures later deposits reuse the same ID even after rename. A zero initial amount creates no transaction. Balance and initial transaction creation commit atomically. A duplicate balance label returns 409 without adding another transaction. The limit is three personal balances for free or missing plans; any existing Online balance counts. The lab balance does not count. Paid plans are not subject to this cap.

Rename changes the label/key while preserving the balance ID. Delete validates ownership and checks all linked records, including soft-deleted transactions. A linked transaction blocks deletion with 409 `BALANCE_HAS_TRANSACTIONS`. Either direction of immutable transfer history (including original and reversal) blocks balance deletion with 409 `BALANCE_HAS_TRANSFERS`. Other dependent records return 409. Foreign or missing balance IDs return 404.

### 7.7 Personal categories

| Method | Path | Body | Successful response |
|---|---|---|---|
| GET | `/api/categories` | — | 200, `data.categories` array |
| POST | `/api/categories` | `{ "label": "Food" }` + `X-Idempotency-Key` | 201 or 200 replay, `data.category` |
| PATCH | `/api/categories/{categoryId}` | `{ "label": "Groceries" }` | 200, `data.category` |
| DELETE | `/api/categories/{categoryId}` | — | 204 No Content |

Category results include `id, userId, key, label, isInitialAmount`. Labels are normalized per user, case-insensitive key uniqueness applies. Same create key and normalized payload replays; changed payload returns 409. A category rename preserves its UUIDv7; transaction labels and analytics are derived from its current label and reflect the rename. A category with any linked transactions (including soft-deleted) cannot be deleted (409 `CATEGORY_HAS_TRANSACTIONS`); suggested transaction references also prevent deletion. Foreign or missing UUIDv7 IDs return 404. For transaction create or edit, select an existing category by `categoryId`; this must be owned by the same authenticated user. Legacy text category input is retained for compatibility, but only one category selector is allowed per request.

---

## 8. Analytics

### 8.1 `GET /api/analytics`

Income/expense totals and per-category net balance for the **authenticated user only**.

| Item | Value |
|---|---|
| Auth | Required |
| Rate limited | Yes |
| Query / body | None |

Soft-deleted transactions are excluded.

#### Success `200`

```json
{
  "success": true,
  "message": "Analytics data retrieved successfully",
  "totals": {
    "totalIncome": 5000,
    "totalExpense": 1200,
    "count": 12
  },
  "categoryBreakdown": [
    { "_id": "Salary", "netBalance": 5000 },
    { "_id": "Food", "netBalance": -800 }
  ]
}
```

#### Empty account / no transactions `200`

```json
{
  "success": true,
  "message": "Analytics data retrieved successfully",
  "totals": {
    "totalIncome": 0,
    "totalExpense": 0,
    "count": 0
  },
  "categoryBreakdown": []
}
```

| Field | Meaning |
|---|---|
| `totals.totalIncome` | Sum of income amounts |
| `totals.totalExpense` | Sum of expense amounts |
| `totals.count` | Number of active transactions |
| `categoryBreakdown[]._id` | Category name |
| `categoryBreakdown[].netBalance` | Income positive, expense negative contribution |

Derived balance for UI: `totals.totalIncome - totals.totalExpense`.

#### Failures

| Status | Body | When | Frontend action |
|---|---|---|---|
| `400` / `401` | Auth errors | Cookie issues | Login |
| `429` | Rate limited | Too many calls | Retry later |
| `500` | e.g. `Failed to fetch analytics data` | Unexpected | Error toast |

---

## 9. Frontend handling checklist

Use this when wiring the client so nothing is missed.

### Must always do

- [ ] Send `credentials: "include"` on every API call
- [ ] On `400` with message `No Token is provided` or any `401` → redirect to auth login
- [ ] After login → `GET /users/check` → if `exists === false`, `POST /users/profile` with `{ "name": "..." }` (required)
- [ ] Treat HTTP status as source of truth (do not rely only on `success`)
- [ ] Handle both error shapes: `{ message }` and `{ error: "Invalid Input" }`
- [ ] For transaction/category/lab/transfer creates and transfer reversals: always send `X-Idempotency-Key`; reuse on uncertain retries
- [ ] On `Idempotency-Replay: true` → treat as success
- [ ] On `409` lock → brief wait + retry
- [ ] On `429` → backoff / retry later
- [ ] Never send `type` or `date` on PATCH
- [ ] Send `amount` as an integer paise JSON number; numeric strings and fractional paise are rejected

### Recommended UX mappings

| Backend case | UI behaviour |
|---|---|
| Insufficient balance | Inline error on amount / type=expense |
| Idempotency replay | Silent success / “already saved” |
| Already deleted | Remove row from list |
| Profile already exists (`409`) | Continue into app |
| Missing / invalid `name` on profile create (`400`) | Block onboarding until user provides a name |
| Empty transactions / analytics | Empty states, not errors |
| Network failure after create | Retry same idempotency key; then refresh list |

### Endpoint map (quick)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Database readiness and paise handshake |
| `GET` | `/api/users/check` | Shadow profile exists? |
| `POST` | `/api/users/profile` | Create shadow profile |
| `GET/POST` | `/api/balances` | List/create personal balances |
| `PATCH/DELETE` | `/api/balances/:balanceId` | Rename/delete unused balance |
| `GET/POST` | `/api/categories` | List/create owned categories |
| `PATCH/DELETE` | `/api/categories/:categoryId` | Rename/delete unused category |
| `GET` | `/api/transactions` | List (+ optional filters) |
| `POST` | `/api/transactions` | Create (idempotent) |
| `PATCH` | `/api/transactions/:transactionId` | Update owned txn |
| `DELETE` | `/api/transactions/:transactionId` | Soft-delete owned txn |
| `DELETE` | `/api/labs/transactions` | Hard-delete isolated lab transactions |
| `GET/POST` | `/api/transfers` | Transfer history / move funds (idempotent) |
| `POST` | `/api/transfers/:transferId/reverse` | Full reversal (idempotent, once per original) |
| `GET` | `/api/analytics` | Totals + category breakdown |

### Out of scope on this backend

- Login / logout / register / password reset (auth service)
- Admin / multi-user RBAC
- Arbitrary sorting or numbered-page pagination (cursor listing is supported)
- File uploads
- Webhooks

### Idempotency keys and related resources
All idempotency keys have a real SHA-256 hash. No historical keys are migrated. New transaction and category rows can share a client request key but are isolated by operation type and hash; an already-existing category creates no additional idempotency record. Category created through PATCH (which has no request key) retains a nullable reference.

Development Swagger UI is available at `/api-docs/` and the OpenAPI JSON at `/api-docs/openapi.json` when NODE_ENV=development. Documentation is not served in production.

## Suggested transactions

All endpoints require the normal session cookie and `X-Vaultex-Money-Unit: paise`. A suggested transaction is a reusable template, not an automatic or scheduled ledger write. The limit is six per authenticated user, independent of balances. Creation uses the normal `X-Idempotency-Key` header.

- `GET /api/suggested-transactions` — 200, `data.suggestedTransactions` (array of objects containing `_id`, `balanceId`, `categoryId`, `type`, `defaultAmount` in paise, nullable `description`, `createdAt`, `updatedAt`).
- `POST /api/suggested-transactions` — body `{balanceId, categoryId, type, defaultAmount, description?}`, or `{transactionId}` to copy an owned active transaction. 201, or 200 replay, with `data.suggestedTransaction`. Copying an existing transaction does not link or change the original.
- `PATCH /api/suggested-transactions/:suggestedTransactionId` — any subset of template fields (one or more); 200 with updated `data.suggestedTransaction`.
- `DELETE /api/suggested-transactions/:suggestedTransactionId` — 204; existing real ledger transactions are unaffected.
- `POST /api/suggested-transactions/:suggestedTransactionId/use` — `{}` uses default amount; `{amount}` overrides it for this transaction only. 201/200 with the existing transaction response (`transactionID`, `transactionData`, `balancePaise`). Uses current server timestamp for ledger date and database creation/update times. Each intentional use has a fresh key; retry with the same key and selection. Replay remains valid even after editing or deleting the template; a different amount or template with the same key returns 409.

Regular `POST /api/transactions` accepts optional `saveAsSuggested: true`. The transaction, balance update, idempotency record and new suggested template commit or roll back together. If six templates already exist, a new template creation returns 409 `SUGGESTED_TRANSACTION_LIMIT_REACHED`. A matching idempotent replay still succeeds at the limit, and normal transactions without the checkbox remain available. Owned balance and category are required; foreign/missing resources return 404, malformed UUIDv7 or invalid amounts/types return 400. Deleting a balance or category referenced by a template returns 409 (even without a ledger transaction referencing it). Use the regular schema migration `npm run db:migrate` for the additive template description and idempotency columns; no repeat user-data import.

## Occasions

Use the existing `occasions` and `occasion_entries` tables. An occasion has a name, single event date (`happenedAt`, YYYY-MM-DD or ISO timestamp with timezone) and optional description. There is no per-user occasion or membership limit. A real transaction can belong to many occasions but once per occasion. Memberships never change balance or global financial analytics. All routes below require the normal authenticated session and paise marker.

- `GET /api/occasions?limit=20&cursor=...` — `data:{occasions,nextCursor,hasMore}`. Each summary has `_id, occasionName, happenedAt, description, createdAt, updatedAt, transactionCount, totalExpensePaise, totalIncomePaise`. Totals and count include all active linked transactions regardless of page size. Default limit 20, allowed 1–50, UUIDv7 descending ID order; pass the returned cursor unchanged.
- `POST /api/occasions` — `{occasionName,happenedAt,description?}`, idempotency header required, 201 or 200 replay with `data.occasion`. Name max 100 characters, description max 500, blank description becomes null. Different input under the same user/type/key or replay after occasion deletion is 409.
- `GET /api/occasions/:occasionId?limit=20&cursor=...` — `data:{occasion,transactions,nextCursor,hasMore}`. Transaction objects have the normal ledger shape; soft-deleted records excluded.
- `PATCH /api/occasions/:occasionId` — nonempty subset of occasionName, happenedAt, description; 200 `data.occasion`.
- `DELETE /api/occasions/:occasionId` — 204, deletes links and occasion only, never the transactions themselves.
- `GET /api/occasions/:occasionId/available-transactions?query=...&limit=20&cursor=...` — `data:{transactions,nextCursor,hasMore}`. Eligible owned active transactions not linked to this occasion (may be linked elsewhere); optional case-insensitive literal substring search in description/category/balance labels.
- `POST /api/occasions/:occasionId/entries` — `{transactionIds:[uuidv7,...]}`, 1–100 IDs per request; 200 `data:{addedCount,alreadyLinkedCount}`. Deduplicates repeated IDs and safely skips existing links. Every item must be an owned active transaction or the entire batch is rejected with 404. No idempotency key needed because the pair is unique.
- `DELETE /api/occasions/:occasionId/entries/:transactionId` — 204 unlink only (idempotent for an already unlinked owned transaction); missing/foreign IDs 404. Allows removing historical soft-deleted memberships.

Regular `POST /api/transactions` additionally accepts optional `occasionIds: [uuidv7,...]` (max 100 per request; duplicates removed). Locks owned occasions in stable ID order before the balance lock and inserts links in the same ledger transaction. Invalid/foreign/missing occasions reject the entire transaction. The sorted IDs form part of its idempotency hash; omission/empty list retains the previous hash format. Replays don't recreate removed memberships, including after deleting an occasion. Normal edit/delete of the ledger is unchanged; occasion totals reflect current active ledger values. No new schema migration is needed for this feature (apply all existing stacked migrations as normal).

## Reimbursements (linked expense repayments)

Reimbursements are separate from ordinary income transactions. An authenticated user records who/from where a repayment came and the **receiving balance** that actually received the funds. The original expense remains gross; each active reimbursement credits its chosen balance. Multiple repayments per owned expense are supported, up to the original gross amount in total (no over-reimbursement). All amounts are positive integer paise; source is trimmed, 1–100 characters.

- `GET /api/transactions/:transactionId/reimbursements` — 200 `data:{reimbursements,grossExpensePaise,totalReimbursedPaise,netExpensePaise}`. Only active reimbursements for an owned active expense. Row: `{_id,transactionId,balanceId,balance,amount,source,createdAt,updatedAt,deletedAt}`; balance is receiving account label.
- `POST /api/transactions/:transactionId/reimbursements` — required `X-Idempotency-Key`, body `{balanceId,amount,source}`, 201 or 200 replay `data:{reimbursement,grossExpensePaise,totalReimbursedPaise,netExpensePaise}`. Same key/payload never credits again; changed input or deleted reimbursement replay is 409.
- `PATCH /api/transactions/:transactionId/reimbursements/:reimbursementId` — nonempty subset of amount/source/balanceId; 200 same result shape. Same-balance updates credit/debit only the difference; moving receiving balance atomically reverses old credit and credits the new balance. The original expense cannot change.
- `DELETE /api/transactions/:transactionId/reimbursements/:reimbursementId` — soft deletion (200 with `data:{grossExpensePaise,totalReimbursedPaise,netExpensePaise}`). Reverse the receiving credit exactly once. If insufficient receiving funds, 409 and no changes; repeated deletion 404.

All routes require existing cookie auth, `X-Vaultex-Money-Unit: paise`, UUIDv7 IDs and same-user ownership. Income or malformed data is rejected (400); missing/foreign/deleted resources 404. `REIMBURSEMENT_EXCEEDS_EXPENSE` (409) rejects cap violations. `INSUFFICIENT_REIMBURSEMENT_BALANCE` (409) rejects reversal/decrease/move that would overdraw. `REIMBURSEMENT_ALREADY_DELETED` protects replay after deletion. A regular expense cannot be deleted while active repayments exist (`EXPENSE_HAS_REIMBURSEMENTS`, 409) or reduced below their sum (`EXPENSE_BELOW_REIMBURSEMENTS`, 409). Receiving balances referenced by any reimbursement, even soft-deleted, cannot be deleted.

Normal transaction views include `grossExpensePaise,totalReimbursedPaise,netExpensePaise`, all zero for income; the existing `amount` is the gross ledger amount. Occasion summaries preserve gross `totalExpensePaise` and add `totalReimbursedPaise,netExpensePaise`, based on active linked expenses. Global analytics `totals.totalExpense`, `totalIncome`, and category breakdown retain gross ledger semantics and add `totals.totalReimbursedPaise,totals.netExpensePaise`. No repayment is misclassified as income, no net expense is stored, and no ordinary transaction is fabricated.

Reimbursement writers lock the original expense balance plus all receiving balance rows in ascending UUID order, then re-read expense and reimbursement. The original balance lock serializes active sums with regular expense edits/deletion. Amount and balance changes, credit, idempotency and soft deletion commit atomically; concurrent receiving-balance moves retry a freshly sorted lock set where necessary.

Apply `npm run db:migrate` for additive migration `0004_reimbursement_integrity.sql`. It adds owner, receiving balance, deletion marker, typed idempotency and owner-constrained references. If previously unused reimbursement table unexpectedly contains historical rows, migration aborts before modifying it; do not invent historical balance mappings or credits. Review and backfill them explicitly. No MongoDB user-data import should be rerun.

## Balance transfers and reversal

Authenticated access, `credentials: include` and the paise money-unit marker are required. The API uses the normal authenticated user rate limiter, not the lab quota. Transfer history is separate from personal income/expense transactions and never contributes to their analytics, counts or occasions.

- `POST /api/transfers` with `X-Idempotency-Key`, body `{ "sourceBalanceId": "<UUIDv7>", "destinationBalanceId": "<UUIDv7>", "amount": 1234 }`. Amount is positive integer paise (maximum 100,000,000,000). Both distinct IDs must identify personal balances owned by the authenticated user. There is no lab transfer. Client-provided extra fields (including user ID, date or reversal target) are invalid.
- `POST /api/transfers/:transferId/reverse` with `X-Idempotency-Key` and empty body `{}`. The backend derives the exact opposite direction and full amount from the original owned transfer. There is at most one reversal per original, no reversal of a reversal, and no update or delete endpoint. Original and reversal are both retained.
- Both write routes return 201 `{success:true,message,transfer:{_id,sourceBalanceId,destinationBalanceId,sourceBalance,destinationBalance,amount,createdAt,updatedAt,reversalOfTransferId,reversedByTransferId}}`. Balance labels are derived from current owned account names. An original's `reversalOfTransferId` is null; a reversal's field points to its original. `reversedByTransferId` is derived from the linked reversal (null if none), not a stored status. An identical successful retry returns the same transfer ID and 200 with `Idempotency-Replay: true`, even if current funds are insufficient. A replay may show subsequently renamed labels or a linked reversal.
- Both operations scope keys by authenticated user and type `transfer`, hashing validated semantic input (including operation and original ID for reversal). Distinct input or create/reverse reuse of the same key returns 409 `IDEMPOTENCY_PAYLOAD_MISMATCH`. Failed attempts roll back the claim and both balance effects.
- `GET /api/transfers` returns `{success:true,message,transfers:[...],hasMore,nextCursor}`, newest by createdAt then ID descending, maximum 20 per page. Optional `balanceId` includes both incoming/outgoing records; optional opaque `cursor` must be passed unchanged for the same owner/filter. No current-month default. Invalid cursor/query: 400. Foreign/missing valid balance filter: 404. Responses are no-store.
- Validation failure/missing key/invalid UUID: 400; missing or foreign references: 404. Insufficient debit funds (`INSUFFICIENT_BALANCE`), credit exceeding safe JSON paise range (`BALANCE_LIMIT_EXCEEDED`), already reversed (`TRANSFER_ALREADY_REVERSED`), reversal target itself a reversal (`TRANSFER_IS_REVERSAL`): 409. No mutation on failure. Same-key successful reversal replay precedes duplicate-reversal/funds checks.
- Apply additive Drizzle migration `0006_balance_transfers.sql` before exposing the new UI. Both balances are locked in ascending UUID order irrespective of direction. Both balance effects, transfer and typed idempotency key commit or roll back together. Existing balance deletion checks transfer references under the same row lock; restrictive owner-composite FKs protect history. No other deletion behavior is changed. Reconciliation and discrepancy recording remain a separate future feature.
