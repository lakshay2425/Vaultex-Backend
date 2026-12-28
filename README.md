# Vaultex — Personal Income & Expense Tracker API

Backend for recording and reviewing income and expenses. Authentication uses an external auth service (RS256/JWKS); the shadow profile and ledger are local.

## PostgreSQL branch

This branch uses Express 5, PostgreSQL, Drizzle ORM and Zod. Repository methods own database calls; services map results and controllers handle HTTP.

- Integer paise via BIGINT, exact arithmetic, safe JSON values. Monetary endpoints require the paise version header; see API.md. ₹12.34 = 1234 paise.
- UUIDv7 primary keys for all non-user tables; auth subject stays opaque text. Shared timestamp columns and one schema file per table.
- Scoped idempotency (user + key + request hash); row-lock protected balance and transaction writes.
- Soft deletion; user ownership and relational constraints.
- Default Online balance and per-user normalized category mapping preserve the existing endpoint surface. Other whiteboard tables are schema foundations only.

See [API contract](API.md) and [PostgreSQL design notes](POSTGRES.md). The prior MongoDB architecture decisions are retained as historical context in [decision.md](decision.md).

## Development

Requires Node 22+ and Docker (or an isolated PostgreSQL instance).

```sh
npm ci
docker compose -f Docker/compose.dev.yml up -d
cp .env.sample .env.development
# Configure .env.development; export DATABASE_URL before running migration.
export DATABASE_URL=postgresql://vaultex:vaultex_dev@localhost:5432/vaultex
npm run db:migrate
npm run dev
```

The Drizzle migration creates the schema on an empty database; A repeatable users-only MongoDB import is included; legacy transactions/categories/idempotency keys are not imported; see POSTGRES.md before use. Production cutover is not automated. Do not run it against production without reviewing the subsequent migration plan.

`npm test` runs isolated PGlite PostgreSQL repository tests; no external database required. `npm run db:generate` generates Drizzle migrations for schema changes.

`GET /health` checks PostgreSQL with a 2-second deadline, returns the existing paise handshake on success, or `503` while the database is unavailable or the server drains. On SIGINT/SIGTERM, the HTTP listener stops accepting new work, in-flight requests drain and the PostgreSQL pool closes before exit. The total deadline defaults to 10 seconds via `SHUTDOWN_TIMEOUT_MS` (milliseconds); expiry or cleanup failure exits with status 1. Set the container stop grace period above this deadline (e.g. 30 seconds). Development-only `BYPASS_AUTH=true` assigns the fixed user ID `dev-bypass-user`; never enable in production. Create a shadow profile before writing transactions.

## Development API docs and quality checks

In development only, open `/api-docs/` for Swagger UI or `/api-docs/openapi.json` for the OpenAPI document. Both and their static assets return 404 outside development. See [testers.md](testers.md) for the test inventory and commands. Node 24 is required for HTTP test module mocks. Husky pre-commit: lint and tests; pre-push: build; GitHub Actions verifies lint/tests/build on PRs and main pushes.
