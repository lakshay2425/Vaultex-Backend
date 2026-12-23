# Vaultex PostgreSQL foundation

This is a stacked backend-only schema and repository change. Existing auth subject IDs stay opaque text. Transaction IDs remain 24-hex strings (generated using 12 random bytes) to preserve routing and future legacy ID mapping. New relational entity IDs use UUIDs.

- Amount columns use PostgreSQL BIGINT; all writes/reads are integer paise. API inputs are positive numeric integers, up to 100,000,000,000 paise (₹1 billion). No rounding. Arithmetic uses BigInt; before JSON serialization values are checked for safe integers, never silently rounded. A pathological aggregate outside JS safe range currently fails explicitly rather than returning an inaccurate number. Frontend must switch to paise on both read and write before rollout.
- New users receive a default balance. Migrated users initially retain no balance/category rows; the first write lazily creates the default balance from active legacy transactions. Existing API writes target that balance; category names resolve per user, preserving the existing case-sensitive string behavior. Multiple-balance UI, opening-balance configuration, suggested transactions, reimbursements and occasions are schema groundwork, not new endpoints. A configured opening balance should be represented as an income ledger transaction (not an unaccounted initial amount).
- Balance updates and ledger mutations are atomic under a database user row lock. Keep the existing in-process lock only as a fast rejection mechanism; it is not the source of balance truth. Existing update/delete behavior (which can lead to negative balances) is retained; product policy for preventing negative balances on update/delete is a separate decision.
- Idempotency is scoped by user, operation type and key; a hash of validated monetary/type/date/category/description input is checked before replay, different payloads are rejected with 409. Key and transaction commit atomically. User ownership is enforced with composite foreign keys to balance/category/idempotency; occasion entries also use composite ownership FKs.
- Reimbursement owner is derived through the transaction association; suggested default amount can be zero. Soft-deleted transactions do not contribute to analytics, and repeated delete cannot decrement twice.
- The schema migration creates tables on an empty PostgreSQL database. The data migration preserves original user and transaction IDs, timestamps and deleted rows. Legacy category text is kept on each migrated transaction with nullable category and balance links. Idempotency rows are populated to preserve existing keys; operation is transaction.create and hash is NULL because the original validated payload hash cannot be recovered. A retry with such a key returns 409 rather than guessing or creating a duplicate. Other tables remain empty at migration time.

## Data migration and reconciliation

Stop MongoDB and PostgreSQL application writers. Back up both databases and test first on copies. Start both databases with the development Compose file; apply the Drizzle schema to the intended PostgreSQL database, then:

```sh
export DATABASE_URL=postgresql://vaultex:vaultex_dev@localhost:5432/vaultex
export MONGO_URI=mongodb://vaultex:vaultex_dev@localhost:27017/?authSource=admin
export MONGO_DB_NAME=vaultex
CONFIRM_MIGRATION=yes npm run db:migrate:data
```

Run it again before cutover: insertion counts must be zero. It imports users/transactions in one PostgreSQL transaction, compares existing records rather than overwriting, rejects mismatches and orphans, preserves soft-deleted rows, prints total and per-user counts and net active paise in both databases. The source and target must remain quiescent; MongoDB reads are not a cross-database snapshot. Existing non-matching target data aborts and rolls back. A rerun is intentionally not supported after application writes start.

Potential blockers: malformed/missing legacy timestamps, names, categories, IDs or keys; orphan transactions; legacy fractional/sub-paise or out-of-range values; duplicate idempotency associations; target schema drift; large datasets (single transaction and ID sets use resources); old frontend rupee writes; negative legacy balances. Inspect errors and decide corrections explicitly, never silently round monetary values or invent payload hashes. Keep source read-only and preserve backup for rollback. No production migration was executed.

For a real local Docker smoke test, create a fresh PostgreSQL database named `vaultex_test` (e.g. `docker compose -f Docker/compose.dev.yml exec postgres createdb -U vaultex vaultex_test`), set `DATABASE_URL` to it and apply `npm run db:migrate`. Set `MONGO_DB_NAME=vaultex_test` and the local Mongo URI above; run `npm run test:migration:docker`. This seeds a disposable Mongo database, then tests the real cursor/import twice; it refuses non-local or non-test database names and preexisting source records. Use a fresh target too. Container smoke test is separate from the always-local PGlite unit/integration tests.
