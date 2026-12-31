# Backend API test guide

The focused automated coverage is in `test/labs.test.js`; run it with:

```sh
node --test test/labs.test.js
```

Run the full test suite and lint before release:

```sh
npm test
npm run lint
```

## Health and shutdown

- GET /health without login: a healthy PostgreSQL connection returns 200, the existing paise marker and `Cache-Control: no-store`.
- In a disposable/local test environment only, stop or disconnect PostgreSQL after startup; the same route should return 503 with a generic message within about 2 seconds, then recover after reconnect. Never disrupt a deployed database.
- Send SIGINT or SIGTERM to the Node process (container stops should forward directly to Node). Check new requests are refused or receive 503; in-flight requests finish before the pool closes. A stuck request or database close must not prevent exit after the 10-second total grace period.
- `npm test` covers the HTTP response contract, timeout and signal paths using isolated fixtures.

## Request setup

Use an authenticated session cookie and include the paise contract header on every balance or lab request:

```powershell
$Api = "http://localhost:3000/api"
$Headers = @{
  Cookie = "token=<session-jwt>"
  "X-Vaultex-Money-Unit" = "paise"
}
```

Replace `<session-jwt>` with a local test user's token. Amounts in request and response bodies are integer paise.

## Lab idempotency

Create a transaction with a stable key and payload. Re-send the exact same request with the same key:

```powershell
$Headers["X-Idempotency-Key"] = "manual-idem-001"
$Body = @{
  amount = 250
  type = "income"
  date = "2025-01-15T12:00:00.000Z"
  category = "Idempotency Lab"
  description = "Replay check"
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$Api/labs/transactions" -Headers $Headers -ContentType "application/json" -Body $Body
```

Expected: the first request returns `201`; the retry returns `200`, includes `Idempotency-Replay: true`, and returns the same `transactionID`. `GET /api/labs/balance` should reflect the income only once.

Change only `description`, keep the same key, and retry. Expected: HTTP `409`, code `IDEMPOTENCY_PAYLOAD_MISMATCH`, and no balance change. The server computes the payload hash; clients must not send one.

## Concurrency lock modes

The header applies only to `Concurrency Lab` transaction creates. Omit it or use `wait` for normal serialized execution:

```powershell
$Headers["X-Idempotency-Key"] = "manual-wait-001"
$Headers["X-Lab-Lock-Mode"] = "wait"
$Body = @{
  amount = 125
  type = "expense"
  date = "2025-01-15T12:00:00.000Z"
  category = "Concurrency Lab"
  description = "Wait for row lock"
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$Api/labs/transactions" -Headers $Headers -ContentType "application/json" -Body $Body
```

To exercise `nowait` reliably, start a SQL transaction as the same application user and hold the user's lab-balance row lock:

```sql
BEGIN;
SELECT user_id FROM lab_balances WHERE user_id = '<authenticated-user-id>' FOR UPDATE;
-- Keep this transaction open while sending the API request from another terminal.
```

Set `X-Lab-Lock-Mode` to `nowait`, use category `Concurrency Lab`, and submit a transaction. Expected: HTTP `409` with code `LAB_LOCK_UNAVAILABLE`; the balance and transaction table remain unchanged. Then send a distinct request with mode `wait`: it should remain pending until the SQL session runs `COMMIT`, then succeed. Always commit or roll back the SQL session after the check.

Invalid values such as `immediate`, or a lock-mode header with `Idempotency Lab` or `Concurrency Lab Seed`, must return HTTP `400`. Personal transaction endpoints ignore this header and retain their normal lock behavior.

## Shared lab balance and isolation

Use `Concurrency Lab Seed` with `type: income` to add simulated funds. Confirm `GET /api/labs/balance` reports the updated `balancePaise`; both labs read the same lab balance.

Verify isolation by checking that lab transactions do not appear in personal transaction history or analytics and do not change the user's personal Online balance. The lab API intentionally has no transaction-list endpoint.

## Deletion and user ownership

Create a lab transaction, then call:

```text
DELETE /api/labs/transactions/{labTransactionId}
```

Expected: HTTP 204 No Content. The transaction is hard-deleted, the lab balance is reversed, and reusing its idempotency key with the same payload creates a new transaction. A second user attempting to delete that ID must receive `404` and must not affect either user's lab balance.

`DELETE /api/labs/transactions` hard-deletes all of the authenticated user's lab transactions, reverses their net effect atomically, and returns HTTP 204 No Content; refetch the lab balance afterward. It must not change personal transactions or analytics.

## Personal balance limit

For a free or missing-plan user, count the default `Online` balance as one. Create two more personal balances successfully; the next create must return HTTP `409` with code `PERSONAL_BALANCE_LIMIT_REACHED`. Concurrent create requests must not raise the final personal balance count above three. The lab balance is separate and does not count. A user with a paid plan is not subject to this three-balance cap.


## Personal transaction balance locking

Use GET /api/balances to select a UUIDv7 balance ID. POST /api/transactions requires that ID plus the paise and idempotency headers; it returns the actual balance label, ID and updated balancePaise. PATCH and DELETE derive the balance from the stored transaction, never from the body.

- Missing/invalid balanceId returns 400; nonexistent or another user's balanceId returns 404.
- Same balance + concurrent expenses cannot both spend the same funds. Requests wait rather than fail fast.
- Different balances + different keys can proceed concurrently, with independent balance effects.
- Same user/key with different balance IDs returns 409 for the losing request; identical retries return the existing transaction without incrementing twice.
- Concurrent first use of the same category across balances creates one category, not duplicate rows or orphaned category idempotency records.
- A failed expense rolls back its newly claimed key; retrying after adding funds works.
- Concurrent edit/delete re-reads the active transaction after locking, so the balance effect is applied exactly once.
- Lab transactions and lab balances remain separate; the three-personal-balance limit is still serialized at the user level.

Use a disposable PostgreSQL database for the lock-contention test: hold an owned personal balance row with SELECT FOR UPDATE in a separate SQL transaction, then submit two distinct create requests on that row and a different balance row. Only the same-balance request should wait until COMMIT/ROLLBACK. Avoid using shared idempotency keys or a new shared category for this particular independence test.


Run the multi-connection test against a disposable local PostgreSQL database using `VAULTEX_TEST_POSTGRES_URL=postgresql://... node --test test/personal-balance-locks.test.js`. The test requires CREATEDB and creates and cleans up its own isolated temporary database; without this explicit variable, the real PostgreSQL case is skipped.


## Full HTTP regression and quality gates

- `npm run test:http`: real Express app/router, synthetic JWT verifier and isolated PGlite fixture. No external auth or production database access.
- `npm test`: HTTP, migration, repository, schema and lab tests. The optional native multi-connection and settings HTTP tests run in CI against disposable PostgreSQL 16.
- `npm run lint`: existing formatting rules plus JavaScript correctness rules.
- `npm run build`: checks JavaScript syntax and the production app import graph without connecting to a database.
- Pre-commit runs lint + tests; pre-push runs only build. CI runs all three for pull requests and main/staging pushes.

| Scenario | Expected |
|---|---|
| Health / development Swagger | 200, JSON and UI available only in development |
| Production docs and auth bypass | Docs/assets 404; missing login rejected |
| Missing/invalid/expired login on protected routes | 400/401 |
| Unauthenticated/invalid-token POST transaction, balance, category; PATCH transaction or balance | 400/401, no transaction, balance, category or idempotency row changes |
| Successful create transaction / balance / category | 201; expected owned row and amount |
| Same idempotency key and identical payload | 200, same transaction ID, replay header, no duplicate debit/credit |
| Same idempotency key and different payload | 409, original transaction and balance unchanged |
| Create transaction using another user's balance ID; update another user's balance | 404, no unauthorized changes |
| Update another user's transaction | 404 |
| Insufficient balance for expense | 400, no transaction or idempotency claim, balance unchanged |
| Unsupported type (not income/expense) or zero/negative amount on create; negative amount on edit | 400 |
| Edit an already soft-deleted transaction | 404, original amount/deletedAt and balance unchanged |
| Create profile / duplicate / migrated profile | 201/409; new profiles have only lab balance; imported profiles retain Online balance |
| Missing or invalid amount, balance ID, key; invalid category/date | 400 |
| Nonexistent or other user's personal balance | 404 |
| Create, replay, changed amount or balance with same key | 201/200/409 |
| Another user reuses the same key | Independent transaction |
| Filtered list and analytics | Own active personal rows only |
| Edit/delete another user's transaction, deleted or nonexistent UUIDv7 | 404 |
| Edit / soft-delete | 200, balance effects applied once |
| Personal balance creation and cap | 201 then 409; lab excluded |
| Lab wait/nowait requests | 201 if successful, 409 LAB_LOCK_UNAVAILABLE on actual contention |
| Lab identical and differing payload retries | 200 replay, 409 IDEMPOTENCY_PAYLOAD_MISMATCH |
| Lab hard-delete, repeated clear and cross-owner delete | 204, 204, 404; no personal effect |
| Forced database failure | 500 with safe message |
| 100 successful general requests, next request | 429, other user unaffected |
| 80 lab requests (mixed success, replay, validation failure, conflict), next request | 429 LAB_RATE_LIMIT_EXCEEDED with Retry-After; normal routes and another lab user unaffected |

Auth cryptographic verification, browser login and deployment still need staging validation with test accounts.

## Settings and new-profile flow

- New profiles create a lab balance only; personal list returns an empty array.
- POST /api/balances with integer initialAmount > 0 creates an income transaction on that balance atomically. Zero creates no transaction.
- The first positive initial amount creates/reuses the Initial Amount category. Later positive amounts reuse its UUID even if renamed. Concurrent balance creates respect the free plan limit.
- POST /api/categories requires a user-scoped idempotency key. Identical retries return 200 with the same category; changed payloads and duplicate labels return 409.
- PATCH settings preserves identifiers; transaction history and analytics show current labels. Foreign UUIDs return 404.
- DELETE settings returns 204 when no references exist. Active and soft-deleted transaction references must return 409. Creation/deletion races must never create an orphaned reference.
- POST/PATCH transaction accepts an owned categoryId. A foreign ID returns 404 and cannot change balances; changing categoryId for the same create key returns 409.
- Run npm test for repository coverage. Set VAULTEX_TEST_POSTGRES_URL only to a disposable PostgreSQL server to exercise actual HTTP and multiple-connection races (each native test creates/cleans its own database).

## Suggested transactions

| Case | Expected |
| --- | --- |
| List, create, edit, delete own template | 200, 201, 200, 204; setting does not change balance |
| Create template using owned transaction ID | 201, snapshot of active transaction fields |
| Missing/invalid auth, missing key, malformed IDs/amount/type | 400/401; no writes |
| Foreign balance, category, transaction or template; nonexistent UUIDv7 | 404; no cross-user read/write |
| Create six; seventh via Settings or transaction checkbox | 409 SUGGESTED_TRANSACTION_LIMIT_REACHED; no ledger or key change |
| Concurrent create via Settings and checkbox at five templates (native PostgreSQL) | Exactly one accepted; six total; losing transaction rolled back |
| Same create key/payload even at six; changed payload | 200 replay / 409; no duplicate template |
| Create actual transaction with checkbox | 201; ledger, balance and template committed atomically; replay 200 |
| Use default / override amount | 201; today, correct amount and balance; template unchanged |
| Retry same use after edit/delete; changed payload | Original transaction 200; 409 for changed selection |
| Insufficient funds / invalid override | 400; no ledger/balance change |
| Delete unused category or balance with template reference | 409; remove template first; then normal deletion rules apply |

## Occasions

| Case | Expected |
| --- | --- |
| List/create/update/delete owned occasion | 200/201/200/204; single date, no per-user limit |
| Create same key/payload, changed input, replay deleted occasion | 200 replay / 409 / 409; no duplicate or recreation |
| Invalid ID/date/name/page/cursor, missing token/key | 400 or existing 401 token rejection |
| Foreign occasion or nonexistent ID | 404 for detail, mutations and available picker |
| Link batch with foreign/missing/deleted or malformed transaction | 404 / 400; entire batch unchanged |
| Link duplicate IDs / existing memberships, repeat batch | 200, counts of added vs existing, one unique pair |
| Same transaction linked to two occasions | Each occasion reflects record; global analytics and balance unchanged |
| List beyond 20 occasions and detail/eligible list beyond 50 items | Stable cursor, no duplicates; full active summary independent of detail page |
| Search available by description/category/balance | Owned active results, excludes existing links only for current occasion |
| Transaction create with selected occasion IDs | Atomic ledger and membership writes; changed IDs with same key 409; retries no duplicate |
| Delete a real linked transaction (soft delete) | Excluded from occasion count, totals and available items; unlink permissible |
| Unlink/delete occasion | Keeps real transactions/balances; idempotent unlink for owned transaction |
| Real PostgreSQL simultaneous occasion create, link and deletion | One idempotency replay, duplicate links skipped; no orphan links or false ledger changes |

## Reimbursements

| Case | Expected |
| --- | --- |
| List, create, update source/amount/receiving balance, delete own expense reimbursement | 200/201/200/200; atomic receiving credit/reversal; gross original unchanged |
| Missing/invalid auth on create, edit or delete | 400/401 per auth contract; no mutation |
| Invalid UUIDv7 or zero/negative/fractional amount/blank source | 400 |
| Missing/other-user original, balance or reimbursement; invalid nested association | 404; no data/credit leak |
| Income original | 400 |
| Single or cumulative sum greater than expense | 409 REIMBURSEMENT_EXCEEDS_EXPENSE; no claimed key or credit |
| Same key/payload vs different payload | 200 replay same ID / 409; no extra credit |
| Move receiving balance or decrease amount with insufficient reversal funds | 409 INSUFFICIENT_REIMBURSEMENT_BALANCE; all rows unchanged |
| Deleting reimbursement after spending the receiving credit | 409 INSUFFICIENT_REIMBURSEMENT_BALANCE; no soft delete/debit |
| Repeated delete or replay deleted reimbursement | 404 / 409; no second debit or recreation |
| Reduce expense below reimbursed total, or delete expense with active payments | 409 EXPENSE_BELOW_REIMBURSEMENTS / EXPENSE_HAS_REIMBURSEMENTS |
| Receiving balance deletion with active or historical reimbursement | 409 BALANCE_HAS_REFERENCES |
| Ordinary ledger and occasion summaries / analytics | gross amount remains, derived active reimbursements and net, no new normal income row |
| Real PostgreSQL simultaneous creates on separate receiving balances | cumulative cap enforced; same-key retries credit once |
| Real PostgreSQL concurrent receiving move, ordinary debit/reversal, repeated delete, original delete/create race | no overdraft, duplicate credit/debit, or reimbursement against deleted expense |
| Unexpected historical reimbursement migration rows | explicit failure; no fabricated mapping, no destructive backfill |


### Paginated personal transaction listing
- Public HTTP app, synthetic auth and isolated PostgreSQL/PGlite: explicit current/older-month filters, 20-result pages and stable date/ID cursor through ties and exact microseconds; continuation after soft-deleted boundary.
- DST and local-calendar midnight edges, leap day validation, invalid dates/ranges/time zones/cursor, query shape and mismatched filter/owner rejection.
- Ownership of selected balance/categories, ANY category filter, case-insensitive literal partial description/category display label, type filters and no personal lab/deleted/foreign leaks.
- Empty and final page metadata, unpaginated legacy type/category response without silent truncation, no-store header, additive partial index migration.
- Same test runs against native PostgreSQL when `VAULTEX_TEST_POSTGRES_URL` points to the disposable CI server; otherwise PGlite.

## Immutable balance transfers and reversal

- Real Express app, authenticated synthetic JWT identities, paise marker, strict semantic payload and idempotency header validation; distinct owned personal accounts only. Missing/foreign UUIDv7, same ID, invalid money, lab and overspend rejection leave no effects or key.
- Exact paise debit/credit and unchanged overall wealth, ordinary transaction counts, income and expense analytics. Owner-only history pagination through tied timestamps using createdAt + ID, optional either-direction balance filter and scoped cursor.
- Same key/semantic payload returns original ID after funds have changed; disjoint pairs and create/reversal key mismatch return 409. Failure after debit/credit rolls back the whole transaction including the key.
- Full server-derived reversal, original unchanged, one reversal even with different keys, replay safe, rejection of foreign/missing/reversal targets, client-provided override fields and insufficient receiving-account funds.
- Native PostgreSQL: opposing directions, overdraw races, same-key disjoint pairs, simultaneous reversals, and balance deletion versus transfer in both lock orders. Restrictive composite FKs and reference guard prevent deleted accounts leaving dangling ledger rows.
- Migration 0006 appends only the transfer table, constraints and history indexes. Existing ledger rows and schema migrations remain unchanged.
