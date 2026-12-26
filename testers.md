# Vaultex backend test cases

This editable test inventory covers the existing PostgreSQL API. All fixtures are synthetic. No production credentials or external auth traffic are required.

## Running locally and in CI

- `npm ci` (Node 24).
- `npm run lint` checks JavaScript correctness rules.
- `npm test` runs isolated PostgreSQL/PGlite repository, migration, money-unit and HTTP integration tests.
- `npm run test:http` runs HTTP, development Swagger and production-gating tests.
- `npm run build` validates JavaScript syntax plus the production app's real import graph, without listening or connecting to a database.
- Husky pre-commit runs lint and tests; pre-push runs build. CI runs lint, tests and build on PRs (including stacked branches) and pushes to main.
- For optional native MongoDB→PostgreSQL migration testing, use the disposable Docker harness in [POSTGRES.md](POSTGRES.md). It's intentionally excluded from automated `npm test`.

The HTTP suite uses the real Express app, router, auth middleware, controllers, repositories, DB schema and rate limiter. Node module mocks substitute an in-memory PostgreSQL/PGlite database and a synthetic JWT verifier (no actual JWKS network/signature validation). The production-gate test imports the real app with an unreachable loopback DSN; no DB connection is opened. No production auth bypass is used.

## HTTP regression cases

| Case | Request / fixture | Expected |
|---|---|---|
| H01 | GET /health | 200, paise compatibility header and body |
| H02 | Development Swagger UI, CSS and JSON | 200; only existing routes documented |
| H03 | Production Swagger UI, JSON and assets | 404; dev auth bypass ignored |
| H04 | Missing/incorrect money-unit header | 409 MONEY_UNIT_UPDATE_REQUIRED, no DB write |
| A01 | Missing login cookie for profile/list/analytics | 400 (existing contract) |
| A02 | Invalid/expired token or missing subject | 401 |
| U01 | Missing/blank profile name | 400 |
| U02 | Own profile check, create, duplicate create | 200 false, 201, 409 |
| U03 | Transaction creation without shadow profile | 400 |
| T01 | Missing idempotency header; fractional/string/zero amount, invalid type, future date, blank category, overlong description | 400 |
| T02 | Expense without sufficient funds | 400 |
| T03 | Create income in paise and linked Online balance/category | 201; no rounding |
| T04 | Same user/type/key and same normalized payload | 200, replay header and same ID |
| T05 | Same key but changed payload | 409; no duplicate |
| T06 | Same client key used by category and transaction types | Two separate real hashes/key rows, atomically linked |
| T07 | Existing normalized category on new transaction | New transaction key only; no category duplicate |
| T08 | Another user may use same key | 201 with independent records |
| T09 | Users-only migrated profile; first new transaction, same-key replay, changed-payload conflict, rerun | Existing profile and zero totals/list; 201 with real scoped hashes, 200 same ID replay, 409 mismatch; rerun preserves balance and ledger |
| T10 | List and category/type filtering | Active owner records only, case-normalized filter; invalid type 400 |
| T11 | PATCH/DELETE another user's transaction | 403, unaffected |
| T12 | Malformed/24-hex/UUIDv4/wrong-variant ID, valid but nonexistent UUIDv7, empty or invalid update | 400/404 |
| T13 | Edit amount/category/description | 200; correct paise and balance |
| T14 | Analytics, cross-user separation | Correct totals, categories and counts |
| T15 | Soft-delete then repeated delete/edit | 200 then 400, ledger unchanged; excluded from list/analytics |
| T16 | Bulk delete lab rows and repeat | 200 with correct affected count/balance; repeat zero, other user untouched |
| T17 | Busy user lock, mismatched in-flight key | 409 |
| T18 | Database query failure | 500 with safe operation message |
| R01 | 100 successful requests by one synthetic user, then next | 429; second user unaffected |

## Database-level coverage

See `test/repositories.test.js`, `test/migration.test.js`, `test/schema.test.js` and `test/transaction-id.test.js`: generated UUIDv7 IDs for all eight non-user tables, typed FKs, database ID checks, shared timestamps and route ID validation; BIGINT paise, exact rupee conversion, ownership and operation-type FKs, valid SHA-256 hash constraint and placeholder rejection, normalized categories, Online balance reconciliation, users-only import, idempotent reruns that preserve existing activity, rejected corrupted source, failed transaction rollback, deleted-record exclusions.

## Additional manual or future validation

- Real auth service login, RS256/JWKS signature verification, expired real token and cookie flags in a disposable integration environment.
- Browser rendering and try-it-out with dev auth cookie; deployment topology/CORS/PWA handshakes.
- Concurrent load with multiple real PostgreSQL connections/processes and a large synthetic dataset.
- Real MongoDB/PostgreSQL container migration harness and backup/restore drill; no production migration from tests.
- Add API cases only when occasion, reimbursement, or suggested-transaction endpoints exist; this PR does not implement those APIs.
