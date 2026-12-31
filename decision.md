# Vaultex architecture and product decision log

**Snapshot:** 31 December 2026. Covers the initial backend/frontend PRs through backend #12 and frontend #9, plus later agreed design discussions and the transfer feature branch. This is a rationale/reference log, not a release announcement or the API contract. [API.md](API.md), [OpenAPI](openapi.yaml), [testers.md](testers.md), the corresponding PRs and implementation remain the contract/test references. Existing historical MongoDB decisions are retained below; later decisions explicitly supersede cache/locking/lab behavior. The [frontend's original decision log](https://github.com/lakshay2425/Vaultex-Frontend/blob/26b06238f743be8edddc561f8671ade8515c6c7b/decision.md) and [offline notes](https://github.com/lakshay2425/Vaultex-Frontend/blob/26b06238f743be8edddc561f8671ade8515c6c7b/offline.md) remain companion sources.

## Index

- [VTX-001 Product origin and scope](#vtx-001-product-origin-and-scope)
- [VTX-002 First PR and dependency history](#vtx-002-first-pr-and-dependency-history)
- [VTX-003 Repository layer before database migration](#vtx-003-repository-layer-before-database-migration)
- [VTX-004 PostgreSQL relational schema and identifiers](#vtx-004-postgresql-relational-schema-and-identifiers)
- [VTX-005 Exact money and API versioning](#vtx-005-exact-money-and-api-versioning)
- [VTX-006 Users-only migration and cutover](#vtx-006-users-only-migration-and-cutover)
- [VTX-007 Personal balance locking and idempotency](#vtx-007-personal-balance-locking-and-idempotency)
- [VTX-008 Dedicated laboratory ledger and teaching modes](#vtx-008-dedicated-laboratory-ledger-and-teaching-modes)
- [VTX-009 Test strategy and interfaces](#vtx-009-test-strategy-and-interfaces)
- [VTX-010 Multiple personal balances and categories](#vtx-010-multiple-personal-balances-and-categories)
- [VTX-011 Health readiness shutdown and operational lifecycle](#vtx-011-health-readiness-shutdown-and-operational-lifecycle)
- [VTX-012 Suggested transaction templates](#vtx-012-suggested-transaction-templates)
- [VTX-013 Occasions and membership](#vtx-013-occasions-and-membership)
- [VTX-014 Reimbursements and net expense](#vtx-014-reimbursements-and-net-expense)
- [VTX-015 Cursor pagination search filters and rollout](#vtx-015-cursor-pagination-search-filters-and-rollout)
- [VTX-016 Frontend offline behavior and next dashboard](#vtx-016-frontend-offline-behavior-and-next-dashboard)
- [VTX-017 Proposed immutable balance transfers and reversal](#vtx-017-proposed-immutable-balance-transfers-and-reversal)
- [VTX-018 Proposed confirmation and deletion policy](#vtx-018-proposed-confirmation-and-deletion-policy)
- [VTX-019 Proposed balance reconciliation and discrepancies](#vtx-019-proposed-balance-reconciliation-and-discrepancies)
- [VTX-020 Stacked release and deployment discipline](#vtx-020-stacked-release-and-deployment-discipline)
- [VTX-021 Decision log maintenance](#vtx-021-decision-log-maintenance)
- [VTX-022 Transfer and reversal implementation](#vtx-022-transfer-and-reversal-implementation)

### Historical MongoDB decisions (preserved)

1. [Required `name` on shadow profile creation](#1-required-name-on-shadow-profile-creation)
2. [Write-through balance cache](#2-write-through-balance-cache)
3. [Cache rebuild on miss (all write paths)](#3-cache-rebuild-on-miss-all-write-paths)
4. [Cache entry shape and eviction](#4-cache-entry-shape-and-eviction)
5. [Dependency injection for cache helpers](#5-dependency-injection-for-cache-helpers)
6. [Bulk lab transaction cleanup](#6-bulk-lab-transaction-cleanup)

## Pull request map and status

The links below were checked against GitHub PR history at the snapshot; **merged** means merged to the stated branch, not deployed. The user reported PostgreSQL staging tests on Dec 27, but has not confirmed PostgreSQL production promotion. PRs #8–12 and frontend #5–9 remain open. [Review workflow](#vtx-020-stacked-release-and-deployment-discipline).

| Backend PR | Frontend PR | Main decision(s) / state |
| --- | --- | --- |
| [#1](https://github.com/lakshay2425/Vaultex-Backend/pull/1) | — | Dependency proposal closed without merge |
| [#2](https://github.com/lakshay2425/Vaultex-Backend/pull/2) | [#1](https://github.com/lakshay2425/Vaultex-Frontend/pull/1) | Tracker v1 + authentication and labs; merged main |
| [#3](https://github.com/lakshay2425/Vaultex-Backend/pull/3), [#6](https://github.com/lakshay2425/Vaultex-Backend/pull/6) | — | Repositories; #3 merged staging, #6 staging→main |
| [#4](https://github.com/lakshay2425/Vaultex-Backend/pull/4) | [#2](https://github.com/lakshay2425/Vaultex-Frontend/pull/2) | Relational storage, currency contract, lab isolation; merged staging |
| [#5](https://github.com/lakshay2425/Vaultex-Backend/pull/5) | — | Test/docs/CI quality gates; merged staging |
| [#7](https://github.com/lakshay2425/Vaultex-Backend/pull/7) | [#3](https://github.com/lakshay2425/Vaultex-Frontend/pull/3), [#4](https://github.com/lakshay2425/Vaultex-Frontend/pull/4) | Settings, balances/categories/opening transactions, input controls; merged staging |
| [#8](https://github.com/lakshay2425/Vaultex-Backend/pull/8) | [#5](https://github.com/lakshay2425/Vaultex-Frontend/pull/5) | Health/shutdown, lab quota and scenario modes; open |
| [#9](https://github.com/lakshay2425/Vaultex-Backend/pull/9) | [#6](https://github.com/lakshay2425/Vaultex-Frontend/pull/6) | Suggested transactions; open |
| [#10](https://github.com/lakshay2425/Vaultex-Backend/pull/10) | [#7](https://github.com/lakshay2425/Vaultex-Frontend/pull/7) | Occasions; open |
| [#11](https://github.com/lakshay2425/Vaultex-Backend/pull/11) | [#8](https://github.com/lakshay2425/Vaultex-Frontend/pull/8) | Reimbursements; open |
| [#12](https://github.com/lakshay2425/Vaultex-Backend/pull/12) | [#9](https://github.com/lakshay2425/Vaultex-Frontend/pull/9) | Transaction filters and cursor; open |

A newer architectural decision may be accepted but not yet implemented. [Transfers](#vtx-017-proposed-immutable-balance-transfers-and-reversal) are implemented on the feature branch (VTX-022; not shipped). The broader [deletion](#vtx-018-proposed-confirmation-and-deletion-policy) and [reconciliation](#vtx-019-proposed-balance-reconciliation-and-discrepancies) policies remain planned work only.

## VTX-001 Product origin and scope

**Status:** accepted; first product release merged to main in July 2026.  
**References:** [BE #2](https://github.com/lakshay2425/Vaultex-Backend/pull/2), [FE #1](https://github.com/lakshay2425/Vaultex-Frontend/pull/1), [original frontend decision log](https://github.com/lakshay2425/Vaultex-Frontend/blob/26b06238f743be8edddc561f8671ade8515c6c7b/decision.md).

- Evolve the original FinTech concurrency assessment into a personal income/expense tracker, with a real frontend, a public About page, and educational safety labs. Keep the business ledger simple; labs explain engineering trade-offs, not live banking or a load benchmark.
- External authentication service owns credentials, Google OAuth and logout; Vaultex validates a signed RS256 JWT from the HttpOnly token cookie using JWKS and issuer validation. Use the authenticated token subject as the local shadow user's ID (opaque text); role and plan default to user/free and are not client-controlled. All ledger access is owner-scoped rather than broad role-based visibility. Shadow profile requires a non-empty trimmed name (historical decision 1 below).
- Frontend uses the protected route and profile onboarding gate, cookie-bearing requests, and component → hook → API adapter separation. TanStack Query manages network data; shadcn/ui provides accessible controls and confirmation dialogs. UI must handle HTTP errors, not rely on an inconsistent legacy success boolean. Development bypass and development documentation never enable production auth bypass.
- Early dashboard presented recent transactions and category breakdown together (avoid duplicate cards), then settings PR removed summary/balance panels pending a redesign. Delete confirmation replaced native confirm with a modal. Bulk personal delete remains deferred: a loop of individual deletes can be partially successful and rate limited. Any future bulk operation needs first-class owner-scoped atomic behavior, explicit confirmation and an audit policy.
- Early frontend warned before deletion causing a negative balance but allowed it, because backend also allowed it. This is historical behavior, not a promise that all money movement accepts negatives; proposed dependent-record deletion and reimbursement reversal have stricter requirements in VTX-018.

**Trade-off:** real value tracking and demos share login but should not share personal ledger rows. Prefer transparent, usable workflows over overengineering.

---

## VTX-002 First PR and dependency history

**Status:** historical. [BE #1](https://github.com/lakshay2425/Vaultex-Backend/pull/1) was a Dependabot proposal to upgrade uuid 13→14; closed without merge. No rationale for closing it was recorded in the PR. The migration PR later explicitly validated locked uuid 13.0.0 with PostgreSQL 16; do not infer the unmerged dependency proposal was adopted. [FE #1](https://github.com/lakshay2425/Vaultex-Frontend/pull/1) was the initial frontend.

---

## VTX-003 Repository layer before database migration

**Status:** merged to staging and through [BE #6](https://github.com/lakshay2425/Vaultex-Backend/pull/6) to main on Dec 26, 2026. [BE #3](https://github.com/lakshay2425/Vaultex-Backend/pull/3).

Centralize DB queries in repositories; services retain orchestration/business mapping and controllers HTTP input/response handling. Preserve existing API errors, ownership, aggregation and analytics behavior while refactoring. Explicitly guard editing already soft-deleted rows both in service and the atomic repository mutation; concurrent deletion must not mutate stale cached balance. Keep database error wrapping predictable and injectable dependencies for tests. This allowed replacing Mongoose without mixing persistence calls throughout handlers.

The original write-through in-process per-user balance cache, lock, same-key replay pass-through, hourly cleanup of idle entries (24h), rebuild-on-miss in every write path and category-scoped bulk lab cleanup are preserved verbatim in the historical decisions below. They were reasonable single-process demo trade-offs, but separate replicas can independently accept writes; they are **superseded** by PostgreSQL ledger/balance row transactions and dedicated lab tables. Don't add distributed Redis locking simply to preserve a superseded API behavior.

---

## VTX-004 PostgreSQL relational schema and identifiers

**Status:** merged to staging in [BE #4](https://github.com/lakshay2425/Vaultex-Backend/pull/4); main promotion separate. [POSTGRES.md](POSTGRES.md) describes the original foundation, with later revisions here.

Replace MongoDB with PostgreSQL/Drizzle (Express and Zod remain). Relationships and constraints are valuable for multiple balances, categories, idempotency, reimbursements, occasion membership and transactions. Store relational foreign keys, composite user+referenced-ID FKs where needed, unique keys and amount/type checks. This avoids accidental cross-owner links even when an application check is missed. Validate authenticated ownership in routes/services/repositories too; database constraints are the final defense, not a replacement for application authorization.

Split the schema per table; shared fresh reusable entity/timestamp builders and a compatibility export barrel avoid repeating shared columns or reusing stateful Drizzle column builders. Generate UUIDv7 in the application (PostgreSQL 16 does not generate UUIDv7 natively), native PostgreSQL uuid columns with version/variant checks, and use opaque text for existing auth subjects. Client idempotency keys are independent strings, not necessarily UUIDv7. UUIDv7 gives ordered identifiers without changing the auth service's identity semantics. Use timestamptz for exact instants and common created/updated fields. The ORM update hook updates updatedAt; raw SQL updates must set it explicitly, and raw inserts must supply valid UUIDv7 IDs. Early draft schema changes could be regenerated before release on **fresh** staging only; once a schema is used, append additive migrations and retain old data.

**Trade-off:** more relational schema work and stronger migration discipline in exchange for referential integrity, database-enforced concurrency across processes, and simpler application code.

---

## VTX-005 Exact money and API versioning

**Status:** merged to staging [BE #4](https://github.com/lakshay2425/Vaultex-Backend/pull/4), [FE #2](https://github.com/lakshay2425/Vaultex-Frontend/pull/2).

- All monetary persistence and calculation is integer paise using BIGINT/BigInt. The rupee frontend converts input exactly once to paise at the boundary, rejecting sub-paise or invalid inputs rather than silently rounding; converts responses once into display INR. ₹12.34 must become 1234 paise. API values must be safe JSON integers (per-amount upper bound 100,000,000,000 paise on the documented base contract); overflowing aggregates fail explicitly rather than become imprecise.
- Use X-Vaultex-Money-Unit: paise for monetary requests/responses, with CORS exposure; unmarked/old requests receive 409 MONEY_UNIT_UPDATE_REQUIRED before money changes. Healthy /health advertises paise and is uncached; converted frontend verifies marker before writes, rejects unmarked successes, shares only in-flight probes and does not misclassify money-version failures as lock conflicts. Bust persisted query/PWA versions at the contract change.
- Reject legacy transaction IDs where UUIDv7 is required. Keep opaque auth subject unchanged. Use labels for presentation, UUIDs for relationships.
- [FE #4](https://github.com/lakshay2425/Vaultex-Frontend/pull/4) (staging-merged) standardizes amount input: arrow/spinner step ₹1, preserve manually entered paise, respect zero/positive bounds; request-count field unchanged.

**Why not floats, or silent conversion at every layer?** Financial amounts and retry fingerprints must be exact and consistent. Without marker, older clients would silently create 100×/0.01× amounts. A health check does not make overlapping old/new writers safe during a breaking cutover.

---

## VTX-006 Users-only migration and cutover

**Status:** migration implementation merged to staging [BE #4](https://github.com/lakshay2425/Vaultex-Backend/pull/4); user reported staging workflow tested Dec 27. Production/main PostgreSQL cutover not verified at snapshot date.

- Import only MongoDB **users** with preserved auth IDs, name, role, plan, timestamps, with one initial zero Online personal balance and one isolated lab balance; do not import historical lab/test/personal transactions, categories or idempotency records. This was chosen because most old rows were experiments and the product is being deliberately reset; there were some non-lab real/test rows, so preserve the entire MongoDB backup rather than pretend all legacy history was migrated.
- The importer is idempotent for matching data, reports source/target/matched counts, per-user IDs/balance values, insert counts, checks malformed records and duplicate IDs and rejects mismatches/rolls back rather than overwriting data. Source untouched; existing Online balance value/ID preserved. Never import fake placeholder idempotency hashes: only real SHA-256 digest rows. Imported users get Online; new-signup behavior later changed (VTX-010).
- Stop old MongoDB and PostgreSQL application writers for import/cutover. Back up both, test on fresh disposable/staging DB, apply reviewed schema, run the users-only importer and repeat before real writes (second inserts zero). Validate counts, real authentication, paise roundtrip ₹12.34, normal/lab flows, and old-client write rejection. Keep MongoDB read-only after cutover. The importer may recreate a missing Online key if run later, so separate it from repeatable schema migration and do **not** run it after user ledger activity. After PostgreSQL receives genuine writes, rollback to MongoDB alone loses new activity; preserve/reconcile new ledger before any rollback.
- Use separate PostgreSQL infrastructure credentials/DB/origin and restricted staging login. No production data migration is implied by merging PRs. The owner reviews and controls promotion.

---

## VTX-007 Personal balance locking and idempotency

**Status:** implemented in staging [BE #4](https://github.com/lakshay2425/Vaultex-Backend/pull/4), protected by tests [BE #5](https://github.com/lakshay2425/Vaultex-Backend/pull/5). Current branch behavior described in [API.md](API.md); earlier user-level lock and process-local cache documentation is superseded.

- Balance rows in PostgreSQL are authoritative. Controller performs input/idempotency-key format checks; services/repositories use authenticated user ID and owned balance ID. Acquire SELECT ... FOR UPDATE on that particular row within the same DB transaction; debit/credit ledger adjustment and transaction/idempotency record commit atomically. Update/delete derive the balance from the existing transaction and re-read active row under lock. A deleted transaction is not editable and repeated deletion must not adjust the balance twice.
- Normal operations use the waiting lock (not NOWAIT); same-balance writes serialize, different balances can proceed independently except for shared category/idempotency contention. No in-memory user mutex in normal paths. Multi-account paths (reimbursements and the new transfer feature branch) sort IDs ascending and lock all needed rows in one consistent order regardless of direction, then re-read relevant records; never add a smaller lock later without releasing/retrying.
- Idempotency row key is unique (userId, type, key), with typed composite ownership FK and validated real lowercase SHA-256 hash, no nullable/dummy historical digest. Hash validated semantic payload including balance and category, amount/type/date/description and normalized optional links. Same key/same payload returns previous result; same key/different payload returns 409. User+operation scope separates unrelated operation keys, and DB uniqueness handles races across disjoint balances. A failed request must roll back both claim and balance effects. Frontend retries unchanged original payload with the original key, but new action/new payload uses a new key. Avoid relying on key uniqueness without payload comparison or volatile client-side dedupe.

**Why:** ephemeral mutex/cache are not shared by processes and can become stale; per-user database lock would unnecessarily serialize unrelated personal accounts. Row locks preserve actual ledger integrity, and tests must prove replay and race outcomes rather than just HTTP success.

---

## VTX-008 Dedicated laboratory ledger and teaching modes

**Status:** isolated lab storage merged to staging [BE #4](https://github.com/lakshay2425/Vaultex-Backend/pull/4), UI evolution [FE #2](https://github.com/lakshay2425/Vaultex-Frontend/pull/2) and [FE #3](https://github.com/lakshay2425/Vaultex-Frontend/pull/3); server limit and restored mode UI in **open** [BE #8](https://github.com/lakshay2425/Vaultex-Backend/pull/8), [FE #5](https://github.com/lakshay2425/Vaultex-Frontend/pull/5).

- One isolated lab balance per user (default 1,000,000 paise), shared by both labs, stored separately from personal balances; doesn't count against personal free-plan maximum. Separate lab_transactions rows with fixed globally consistent lab category enum, key and SHA-256 payload hash directly on lab row, unique(user,key). Hard-delete disposable lab transactions and reverse/reset lab balance effects atomically rather than soft-delete production rows or filter personal analytics by magic names. Historical category-scoped DELETE /api/transactions/lab path was superseded by dedicated lab routes; use current [API.md](API.md).
- Idempotency Lab uses exclusive tabs to show same key/same payload replay and same key/different payload rejection. Concurrency Lab submits different keys; user chooses FOR UPDATE (wait and serialize) vs FOR UPDATE NOWAIT (reject contention with 409). Restore two scenarios under [FE #5](https://github.com/lakshay2425/Vaultex-Frontend/pull/5): sufficient mode prevents an oversized total batch on the client; insufficient mode permits it so real backend validation produces insufficient-funds responses. Retain separate last results per four combinations; compare amount×count in exact paise and retry manually with original key.
- Technical explanation should be concise with reasoning/trade-offs, no dense duplicate overview. Hide fixed category inputs. Prior frontend's two runs per lab/two hours remains UX protection; it is not security. BE #8 adds 80 admitted authenticated requests per user/two-hour fixed window across both labs and all methods, counting failures/replays as well as success. Return 429 plus Retry-After; separate general quota unchanged (100 successful requests/15 min). Process-local quotas reset on restart and need shared storage if running several replicas; database integrity is not process-local.

**Trade-off:** demos may intentionally fail and NOWAIT is valid for teaching; the production ledger waits for low normal same-balance concurrency. Teaching behavior must not dictate normal API behavior.

---

## VTX-009 Test strategy and interfaces

**Status:** merged staging [BE #5](https://github.com/lakshay2425/Vaultex-Backend/pull/5); extended in [BE #8](https://github.com/lakshay2425/Vaultex-Backend/pull/8) onward.

Development-only Swagger UI and JSON, static OpenAPI, human [API.md](API.md), [testers.md](testers.md) synchronized. Swagger/static assets not served in production. Preserve repository/service interfaces and legacy response shapes while strengthening validation. Native PostgreSQL 16 tests (including concurrency, isolation, FK, partial constraints) in CI complement fast disposable PGlite tests; no reliance on a production database. Run npm ci, lint, tests, build; Husky pre-commit lint/tests and pre-push build; GitHub CI lint/test/build on PRs/pushes to staging/main. Node 24 in CI for module mocks. Browser integration paired against the matching backend on a disposable DB; test actual user entrypoint and mark real browser/auth/deployment tests unresolved when unavailable.

Coverage includes happy-path transaction/balance/category CRUD, missing and invalid auth, cross-owner category/balance/transaction IDs, UUID/date/amount/type validation, duplicate same payload and mismatch, insufficient funds, free-plan maximum, editing a soft-deleted record, concurrency, and failed operations leaving no balance/idempotency side effects. Later features add cap races, reversal eligibility, multi-account locking, occasion membership dedupe and pagination precision. GitHub CI on latest backend [#12](https://github.com/lakshay2425/Vaultex-Backend/actions/runs/52490995871) passed 45 native tests (no skipped); matching frontend production build and changed-file lint, paired browser smoke verified 20+10 and filter behavior (see [FE #9](https://github.com/lakshay2425/Vaultex-Frontend/pull/9)). Earlier frontend whole-repo lint baseline remains separate debt; report skipped opt-in tests honestly rather than claim coverage not run.

---

## VTX-010 Multiple personal balances and categories

**Status:** merged to staging [BE #7](https://github.com/lakshay2425/Vaultex-Backend/pull/7), [FE #3](https://github.com/lakshay2425/Vaultex-Frontend/pull/3), migration 0002.

- Settings is the management surface for balance/category create, list, rename, delete. New users have only isolated lab balance; existing/imported balances are preserved. Free/missing plan allows up to three personal balances plus the separate lab account. The onboarding call to action opens balances settings if none exists; when a balance exists but no transactions, show first-transaction CTA beneath empty-state text. After activity, create moves into header; filters remain visible for empty results.
- Initial balance amount >0 is a real income transaction created atomically with the balance; zero creates no transaction. Use one special per-user Initial Amount category flagged by isInitialAmount; partial unique index where flag true survives label renames and future balance openings (do not infer by current display label). This avoids unaccounted opening balance and duplicate marker categories.
- Normalize category identity per user (trim/lowercase key, human-readable label) and link by owned category ID; create inline category at bottom of selector, permit category reassign on edit and retain legacy text input during rollout. Categories apply across all balances of that user. Stable IDs mean rename changes visible labels and analytics, not historical ownership. Transaction amount/date/type/balance edit behavior follows API; immutable type/date/balance in current update contract.
- Do not silently delete balance/category with any transaction references (including soft-deleted) or suggested transaction references. Lock target before checks; FKs also block real deletes; return 409 on dependencies, 404 for missing ownership as applicable. Reimbursement storage later adds receiving-balance references; proposed transfers will add both sides. UI confirmation explains rename and deletion implications; display names, never IDs.
- Existing dashboard summary/balance panels temporarily removed pending redesign; retain recent activity and category breakdown at this stage. Future stats-only dashboard in VTX-016.

**Trade-off:** explicit settings and opening ledger entry require a few extra steps, but allow cash/UPI/bank/wallet accounting and trustworthy reconciliation; avoid conflating categories and account balances.

---

## VTX-011 Health readiness shutdown and operational lifecycle

**Status:** open [BE #8](https://github.com/lakshay2425/Vaultex-Backend/pull/8), not deployed.

Unauthenticated GET /health uses SELECT 1 with two-second deadline, coalesces outstanding probes, no-store. Preserve healthy 200 body with paise marker; generic 503 on DB failure/timeout/draining, no internal details exposed. Health is readiness of current DB connection, not evidence of expected revision or successful migration. For SIGINT/SIGTERM stop accepting new HTTP requests, drain in-flight responses/close idle keep-alives, then close PostgreSQL pool. Default 10s total deadline, last second reserved for forced cleanup; repeated signals idempotent, clean exit 0, failure/timeout 1. Runtime Docker CMD Node directly allows signal delivery; keep owner's existing Coolify runtime entrypoint workaround, configure stop grace larger than app deadline (e.g. 30s).

**Why:** healthy process alone doesn't guarantee usable DB, and terminating in-flight ledger writes arbitrarily is undesirable. Bounded shutdown prevents indefinite draining. See [DEPLOYMENT.md](DEPLOYMENT.md) for proposed deployment and outstanding gates.

---

## VTX-012 Suggested transaction templates

**Status:** open [BE #9](https://github.com/lakshay2425/Vaultex-Backend/pull/9), [FE #6](https://github.com/lakshay2425/Vaultex-Frontend/pull/6), additive 0003_suggested_transactions.sql.

Six user-owned templates max; create/edit/delete from Settings, display count, empty-state Settings CTA and quick use on Transactions. Optional save-as-suggested checkbox in ordinary creation hidden at confirmed cap; server validates quota and serializes creation via user row **before** balance locking. Normal ledger writes without checkbox retain per-balance concurrency. All owned balance/category/optional source active transaction IDs validated; template may be copied from an existing transaction. Set default amount, confirm same/default or override, record a real transaction at current server timestamp without editing template. Template itself isn't a ledger transaction. Save-as-suggested commits template, transaction, balance, idempotency together.

Stable use hash represents semantic request, not moving server time/template state; resolve previous committed key before mutable template check, so replays don't become new entries after edit/delete or hitting cap. Direct template creation separately typed. Guard balance/category deletion if even a template references them. Frontend scoped caches refresh actual ledger and settings; stable retry keys. Rationale: common commute/repeated expenses (e.g. ₹48 metro fare) shouldn't require entering every field again, but user must control amount/current action. No background automatic recurring money creation.

---

## VTX-013 Occasions and membership

**Status:** open [BE #10](https://github.com/lakshay2425/Vaultex-Backend/pull/10), [FE #7](https://github.com/lakshay2425/Vaultex-Frontend/pull/7). Existing tables used, no additional migration.

- Occasion is user-owned grouping with name, description and one date (not date range). Unlimited occasions and total memberships. Many-to-many join: each (occasion,transaction) unique; one transaction may belong to several occasions. Membership relates to real owned active transactions only. No duplication of ledger or global analytics. Example outing includes travel, movie and meal costs without storing copies.
- Separate protected list/detail, cards with event/date/count and server-calculated totals; cursor-paginate list/detail and candidate picker (default 20/max 50, bounded batches). Search candidate description/category/balance and exclude transactions already linked to the current occasion, soft-deleted or foreign. Link atomically only after validating entire batch, skip duplicate pairs; no partial acceptance. Unlink deletes membership, not transaction or balance.
- Optional sorted occasion IDs on transaction create; validate/lock owned occasions in stable order, link inside ledger transaction, normalize association IDs in idempotency fingerprint. Replays cannot recreate removed links. Typed occasion create replay after deletion cannot recreate the occasion.
- Current delete occasion hard-deletes its entries then the occasion, never underlying financial data (existing lock/atomic batch). Soft-deleted transactions excluded from summaries, but current transaction delete doesn't proactively remove memberships; proposed confirmed deletion will remove entries (VTX-018). Retain memberships only when parent transaction still active in UI. Backend totals not partial page sums.

**Trade-off:** normalized link table and aggregate query are more complex than array/category duplication; preserve independent grouping and correct global totals. Native PostgreSQL concurrent link/create/delete tests in [CI](https://github.com/lakshay2425/Vaultex-Backend/actions/runs/52320834988).

---

## VTX-014 Reimbursements and net expense

**Status:** open [BE #11](https://github.com/lakshay2425/Vaultex-Backend/pull/11), [FE #8](https://github.com/lakshay2425/Vaultex-Frontend/pull/8). Additive 0004_reimbursement_integrity.sql preflight aborts unexpected legacy reimbursement data rather than assume old credits.

Multiple reimbursements only against an owned active **expense**. Record positive integer paise, source, transaction and independently selected receiving personal balance (e.g. paid ₹3000 from bank; two friends reimburse ₹2000 to cash; effective expense ₹1000). Total active reimbursement cannot exceed original expense. Keep gross original unchanged and derive net gross-minus-active-reimbursements, not persisted or classified as separate income. Credit receiving balance at creation; edit reverses old and credits new amount/account; deletion soft-deletes and subtracts original credit. Apply net per-balance deltas atomically, with insufficient reversal funds rejection. Historical receiving references prevent balance hard-deletion. All writes have authenticated ownership and typed idempotency for create; replay of old key doesn't recreate deleted record and survives receiving-balance edits. Lock original expense account plus affected receiving account(s) in sorted UUID order, re-read state under locks and retry changed lock set rather than deadlock. Shared original lock serializes cap with concurrent writes and expense edits/deletes.

Currently reducing original expense below active total or deleting an expense with active repayments is rejected; remove associated reimbursements first. A new *proposed* confirmed cascading delete behavior is VTX-018, not present in #11. Frontend dialog shows gross/reimbursed/net, source/date/account names; explicit reversal confirmation, exact paise, stable retry, refresh transactions/balances/analytics/occasions after change. Analytics and occasions include separate gross/reimbursed/net totals, not duplicate income. No network N+1. Native PostgreSQL cap/reversal/receiving-account move/expense-deletion races [CI](https://github.com/lakshay2425/Vaultex-Backend/actions/runs/52323523103).

---

## VTX-015 Cursor pagination search filters and rollout

**Status:** open [BE #12](https://github.com/lakshay2425/Vaultex-Backend/pull/12), [FE #9](https://github.com/lakshay2425/Vaultex-Frontend/pull/9); additive migration 0005_transaction_pagination_indexes.sql.

- Default current local month, optionally prior month and inclusive valid date interval; actual calendar dates/leap years, from ≤ to, IANA timezone with UTC fallback. DST-safe half-open SQL interval. Sort by immutable effective transaction date DESC, id DESC (not strictly created_at, because effective date may differ); opaque cursor preserves full DB microseconds, 20 rows and 21st lookahead for hasMore, Load more instead of numbered pages/COUNT. Stable tie-breaker and cursor independent of deleted boundary row, filters/owner tied to cursor. Reapply auth/active criteria on every page.
- Filter by one owned balance or all, income/expense/both, ANY selected owned categories. Literal case-insensitive partial search on description and displayed category name (no separate title field); no wildcard injection/LIKE surprises. Reject invalid/foreign filter IDs. Two partial B-tree indexes for active owner/date/id and owner+balance/date/id; retain existing indexes, no data rewrite.
- Frontend 500ms debounce with AbortSignal/stale response protection, reset cursor on filter change, synchronous in-flight guard/throttle Load more, inline Retry and result-only skeletons, preserve already loaded rows on append failure, empty state keeps filters. Don't make request with invalid date. Account-scoped query; labels not UUIDs. Existing features and dashboard/occasion totals unaffected.
- Explicit cursor opt-in (pagination=cursor); keep old unpaginated endpoint shape/full results for existing PWA tabs and legacy dashboard/occasion readers. New FE fails visibly if pagination envelope missing, no silent truncation. Backend migration/deploy first, then frontend; rollback frontend first. This avoids the incompatible old-tab result loss of forcibly limiting existing calls. No-store on paginated reads.

**Why:** deep OFFSET progressively skips more records and can shift under writes; cursor seek uses indexed ordering, with no unnecessary total count. Trade-off: no random page jump; appropriate to chronological scrolling. Native PG 45 tests and paired production-browser mobile tests documented in PRs.

---

## VTX-016 Frontend offline behavior and next dashboard

**Status:** existing PWA and cached read policy documented in [frontend offline notes](https://github.com/lakshay2425/Vaultex-Frontend/blob/26b06238f743be8edddc561f8671ade8515c6c7b/offline.md); stats-only dashboard **planned**, not implemented by #12.

- Installable PWA uses vite-plugin-pwa/Workbox, auto-update and NetworkFirst route navigation with precached assets, bounded visited-page cache/fallback. Persist successful TanStack Query reads (24h per documented policy) and keep dashboard/transactions reachable offline with stale data or clear no-cache state. Avoid caching authenticated API response in service worker due to cookie/session and cross-user risk. Keep account-scoped query data, verify sign-out/account switching and invalidate persisted cache on contract changes.
- Offline reads may be stale (only fetched filter queries are cached). Login needs network; disable every offline DB/auth write via request interceptor, mutation guard and UI; labs readable but no run/seed/clear offline. No Background Sync/offline queue or optimistic financial writes in this version: avoid undefined reconciliation and duplicate balance changes. IndexedDB/offline draft pattern may later be reused from Resource Hub only with explicit review and integrity safeguards.
- Owner chose future dashboard for statistics **only**, not transaction list. Transactions page remains history/feed. Multiple balances, net reimbursement metrics, and meaningful account stats can be designed after current review; no dashboard redesign in current documentation/transfer scope.

---

## VTX-017 Proposed immutable balance transfers and reversal

**Status:** agreed design (Dec 31); implemented on the transfer feature branch after backend #13, pending review/merge/deployment. See VTX-022. Earlier #12 and frontend #9 do not contain transfers.

**Decision:** a separate transfer history table, not an artificial income+expense transaction pair. Transfers move money from one user's personal balance to another, not spending/earning. Data: UUIDv7, userId, sourceBalanceId, destinationBalanceId, amount in positive paise, timestamps, and typed idempotency reference; owner-composite restrictive FKs on both account references, distinct source/destination check. Index both owner+source and owner+destination for history/reconciliation, checking existing indexes first. New schema through additive migration, no retroactive edits to released migrations.

- Validate authenticated owner of both balances, non-lab, distinct IDs, positive exact amount. Claim/check typed user-scoped idempotency key before any debit. Hash canonical source/destination/amount (plus any other accepted semantic fields); same key/payload returns original successful transfer even if source funds now depleted; different payload 409, including disjoint account pairs. A failed attempt leaves neither money movement nor committed claim. Database uniqueness, not balance locks alone, closes same-key/different-pair race.
- In one synchronous DB transaction acquire both account locks in ascending UUID order irrespective of transfer direction (A→B and B→A lock A first), check both exist/ownership and current funds, atomically deduct source, add destination, insert immutable transfer and idempotency row. Four logical writes plus validation reads/locks; failure rolls everything back. No pending/processing/success state machine: an uncommitted pending row is invisible to others; separately committed pending state introduces crash recovery, TTL and duplicate execution complexity better suited to async external banking. Do not imply one specific SQL query count is mandated.
- Balance deletion already locks targeted balance before checking existing references. Extend it to both source/destination transfer references; if delete wins, lock attempt finds missing balance and transfer aborts; if transfer wins, delete waits then sees committed reference and returns conflict. The DB FKs prevent actual physical delete if reference exists (NO ACTION default or explicit RESTRICT; never CASCADE ledger history). Both concurrent operations must use same account lock convention.
- No transfer edit/delete. A reversal creates a separate new opposite-direction transfer linked to original, with one full reversal per original via a unique nullable reversal_of_transfer_id constraint; retain both rows. Validate original ownership, require an original transfer (not a reversal), derive source/destination and exact amount from the original record server-side rather than trusting client-provided account IDs/amount; reject insufficient funds. Enforce common ordered locks and typed idempotency. Prevent repeated reversal even with another idempotency key (same-key replay still safe); no partial reversal or reversing a reversal. A unique nullable reversal_of_transfer_id means multiple original rows may be NULL, but each non-NULL original reference is unique. Reversal linking constraints must prevent cross-owner/circular/invalid reference. UI history shows names, direction, amount/date and reverse action with explicit confirmation; no UUID-only display or fake income/expense rows.
- Planned tests: unauthenticated/foreign/identical/nonexistent account/invalid or zero amount/lab rejection, insufficient funds, opposite concurrent directions, concurrent transfers from source exceeding funds, same key same payload exactly one transfer, mismatch on disjoint pairs, rollback after debit and concurrent balance deletion in both orders, exact paise, unchanged income/expense/total wealth, reversal replay/max one and insufficient destination funds, paired UI.

**Trade-off:** a separate ledger table complicates reconciliation slightly but preserves financial meaning and history. Use real balance locks plus typed idempotency, not process-local mutex, not async status transitions.

---

## VTX-018 Proposed confirmation and deletion policy

**Status:** design discussion (Dec 31), **not implemented**. No change to #12's expense deletion restriction, and no balance soft-delete migration.

- Transactions and reimbursements are soft-deleted; transferring money is immutable with a separate reversal; categories, balances, suggested templates, occasions, occasion entries and lab rows use hard deletion as applicable. User explicitly deferred balance soft deletion; retained/reference-bearing accounts are protected, hard-delete only zero and fully unreferenced under the intended policy (review explicit zero guard during transfer/deletion implementation). Consider archiving later if user needs inactive accounts hidden, not universal soft deletion. Category and balance references include historical financial rows and templates; restrictive FK prevents physical deletes (PostgreSQL default NO ACTION normally rejects invalid references, RESTRICT cannot be deferred; neither checks soft-delete markers).
- Occasions are grouping metadata, not money; delete an occasion and its membership rows in same transaction, never delete underlying transactions. Owner clarified no need to restrict occasion deletion simply because memberships exist. For a transaction belonging to occasion(s), remove membership rows on confirmed transaction delete (not the occasion); no occasion-entry or occasion soft-delete column needed. Suggested template/category unchanged.
- Currently #11 rejects expense delete if active reimbursements; planned replacement first warns what linked reimbursements/count/total and occasion names/memberships exist, with no mutation. If none, normal deletion confirmation. If dependent records exist, API should return conflict/confirmation info (409) and signed short-lived HMAC confirmation token bound to authenticated user, action/transaction, canonical sorted snapshot of active reimbursement IDs+amounts+receiving balances and membership IDs (include relevant versions), expiry. Frontend sends token back only after explicit confirmation; it cannot forge server signature. No DB token storage needed if HMAC is used correctly; authorize again, recompute under locks, if changed/stale return updated warning rather than deleting unapproved records. Cancel means no change. A token is not a substitute for authentication or transaction-time checks.
- On confirmed expense deletion inspect original/active reimbursements, acquire all original and receiving account row locks sorted ascending, re-read active data and lock actual relevant transaction/membership state to avoid a link insertion race; retry changed affected account set instead of acquiring out of order. Aggregate net reversal per account: refund original expense to spending account, subtract each active reimbursement from receiving account. Same-account net effect matters; don't require funds separately when atomic net credit funds reversal. Every resulting balance must be nonnegative for this linked-operation reversal or reject all with insufficient funds. Example original bank expense ₹3000, cash reimbursements ₹2000; add bank ₹3000, deduct cash ₹2000. If cash only ₹500, reject all. Soft-delete expense and active reimbursements, hard-delete linked occasion entries, change all balances in one transaction. Repeat request can't reverse twice; keep typed key history. If linked rows changed after warning, user must review them again.
- Test cancellation/no mutation, stale/tampered/expired token, concurrent reimbursement create/move/delete, occasion link/unlink races, mixed receiving balances, same-account combined delta, insufficient reversal and rollback, duplicate delete, owner isolation and analytics/occasion totals. This is a separate reviewed behavior change, not implicit in transfer feature.

**Decision criterion:** preserve financial/audit history and referential integrity; hard-delete readily recreated non-financial metadata only when safe. Reversal is preferable to editing immutable transfer history. Soft deletion has query/index/retention/restore complexity and does not solve all ownership or privacy problems by itself.

---

## VTX-019 Proposed balance reconciliation and discrepancies

**Status:** planned follow-up, not implemented; distinct from transfers.

After transfers exist, compare stored authoritative balances against active income (+), expense (–), receiving reimbursements (+), incoming transfer (+), outgoing transfer (–). Initial amount is already an income row, never double-count it. Ignore soft-deleted financial rows and lab ledger. Do not multiply transaction totals by occasion join count. Transfers net to zero at overall wealth; histories may show both ledger/transfer effects but ordinary income/expense reports exclude transfers. Use consistent PostgreSQL snapshot (e.g. read-only REPEATABLE READ) across all reads or a single coherent aggregation; avoid transient mismatch from concurrent commits. Review existing active owner/balance and reimbursement indexes and add only missing incoming/outgoing history or reconciliation indexes based on query plan. Record expected/stored difference as integer paise in a separate discrepancy record (user, balance, observed values, timestamp, unresolved/resolved status) without duplicate unresolved reports on unchanged repeated runs. No automated corrections or silent overwrites; surface review for user/maintenance and audit. If a scheduled run records discrepancy, recheck snapshot freshness and ownership. Define retention/alerting and repair process before implementation.

---

## VTX-020 Stacked release and deployment discipline

**Status:** approved workflow, deployment automation design proposed in [DEPLOYMENT.md](DEPLOYMENT.md); no production deployment or image publication from this document.

Review/migrate/test/merge deliberately on staging, then promote main. Backend #3 already merged to staging and main via #6; #4/#5/#7 and FE #2–4 merged to staging. Owner indicated PR review Jan 1 and Jan 3. Later backend #8→#9→#10→#11→#12 and frontend #5→#6→#7→#8→#9 open as of snapshot; PR target is immediate predecessor, review stack bottom-up, retarget after merge if GitHub doesn't automatically, and test paired contracts. Merged is not proof of deployment; main remains earlier Mongo-era in observed history, user owns cutover. Apply normal Drizzle schema migrations before matching frontend rollout (0000 UUIDv7, 0001 lab storage, 0002 initial-category, 0003 templates, #10 uses existing occasion schema, 0004 reimbursements, 0005 listing indexes, 0006 balance transfers; #5/#8 docs/lifecycle no schema). Never rerun destructive legacy import after real ledger activity.

Proposed CI/CD: build pinned image after successful quality gates, push registry (GHCR preferred, alternatives Docker Hub/cloud/self-hosted), record immutable digest/revision, Coolify authenticated deploy webhook, verify live readiness and actual revision before traffic promotion. Successful webhook only queues deployment. No mutable latest tags, no unreviewed auto-deploy on PRs, separate environments/read-only pull credentials, separate least-privilege tokens. Verify failing readiness retains healthy prior version and drain with container grace above 10s. Do not enable overlapping incompatible clients/writers on breaking Mongo→Postgres transition. Readiness health and security checks won't prove expected revision or schema compatibility, so stage an explicit revision/ready gate test.

**Blocking safety check before publishing an image:** Dockerfile copies root and tracked .env.development filename plus missing ignore rules observed on stack. Exclude sensitive paths (Docker .dockerignore and narrow COPY); scan image layers, not just final files, before publishing even privately. Contents were not inspected; no claim of secret exposure. Preserve the owner's Coolify runtime entrypoint workaround for making required runtime variables available, distinct from baking credentials into an image. Exact deployment settings, production backup, real auth and proof of rollout remain owner-controlled. No workflow/infra changes here.

---

## VTX-021 Decision log maintenance

**Status:** accepted Dec 31. Keep this central backend file as the cross-repo project decision index. Link companion frontend PRs/docs and preserve previous rationales in historical section below.

For every decision-bearing PR, create decision.md if absent; otherwise append new entry with stable ID/heading, date and status, context/decision/rationale/alternatives+trade-offs/impact (including migration, security, backwards compatibility and tests), references to PRs/files/checks, and any superseded decision IDs. Add corresponding index link at the top in the same commit. Do not rewrite historical decisions or claim proposed features are shipped. Mark an older decision superseded and link replacement; change status only with verified PR/rollout evidence. API.md/OpenAPI and actual code describe machine contracts; this file explains the choices. Update narrow source docs that contradict new behavior in the associated implementation PR rather than silently treating stale history as current behavior. No secrets or user finance data in decision notes.

---

## VTX-022 Transfer and reversal implementation

**Status:** implemented in the transfer feature branch (Dec 31, 2026), stacked on [BE #13](https://github.com/lakshay2425/Vaultex-Backend/pull/13). Not merged or deployed.

**Context and decision:** Implement VTX-017 as a synchronous owner-scoped ledger transfer with additive `0006_balance_transfers.sql`. Keep source/destination balance IDs and exact integer paise, app-generated UUIDv7, timestamps, typed idempotency reference and optional reversal-of reference. The two composite account FKs and the self-owner and typed key FKs are restrictive; a nullable unique reversal-of reference enforces at most one reversal. An application check rejects reversing a reversal and derives the exact opposite amount/accounts from the immutable original. API provides immutable history and reverse, no PATCH/DELETE or status columns. Index owner/created/id and owner/source/created/id plus owner/destination/created/id for history, transfer reference checks and future reconciliation.

**Reasoning and trade-offs:** A single transaction claims the user/type/key using PostgreSQL uniqueness before balance changes, locks both account rows in the same ascending UUID order as reimbursements, checks source funds and safe destination range, writes debit, credit and immutable movement. Idempotent replay resolves before funds/reversal checks; operation-tagged hashes prevent reuse across distinct transfers or a create/reverse combination. Original rows do not change when reversed; history joins the reversal ID and balance labels. Checking reversal existence after locking both rows serializes different-key attempts, backed by the unique database constraint. A separate table avoids inflating ordinary income and expense, at the cost of including both directions when implementing reconciliation later.

**Impact and tests:** No change to existing transaction/occasion/reimbursement deletion policy or balance soft deletion. The narrow balance-deletion reference guard rejects either direction of a committed transfer under the existing row lock (even after reversal). A balance deleted first cannot be transferred into/out of; a transfer committed first prevents deletion. Additive migration leaves existing ledger rows untouched. See [API.md](API.md), [OpenAPI](openapi.yaml), [testers.md](testers.md), and `test/transfers.test.js` for the API, exact-money, concurrency, rollback, auth and replay regression. Deploy reviewed backend migration/contract before paired frontend. VTX-018 broader deletion and VTX-019 reconciliation remain out of scope.

---

## Historical MongoDB architecture and design decisions

The following six original decisions are preserved unchanged. They describe the MongoDB-era v1 design, not the PostgreSQL branch's current write/cache/lab behavior (see VTX-003, VTX-004, VTX-007 and VTX-008). Shadow profile name remains required. Original record was already present at the parent of this PR.

## 1. Required `name` on shadow profile creation

### Context

The shadow user profile (`POST /api/users/profile`) originally treated `name` as optional. An empty body `{}` was valid, and the service only added `name` to the payload when it was not `undefined`.

### Decision

**`name` is required** at every layer:

| Layer | Enforcement |
|---|---|
| Zod (`createUserProfileSchema`) | `z.string().trim().min(1)` — no `.optional()` |
| Service (`createUserProfileService`) | Early return `400` with `"Name is required"` before any DB call |
| Mongoose (`user` schema) | `name: { type: String, required: true }` |

### Rationale

- A FinTech-style profile without a display name is a weak onboarding experience and an incomplete record.
- Rejecting invalid payloads **before** `findById` / `create` avoids unnecessary database work.
- Aligning validation (Zod), service logic, and schema prevents drift where the API accepts data the database should not store.

### Alternatives considered

| Option | Why not chosen |
|---|---|
| Keep `name` optional (shadow profile only needs `_id`) | Product decision: profile creation should mean a complete minimal identity |
| Rely on Zod only | Service-level guard adds defense in depth if validation is bypassed in tests or future refactors |

### Consequences

- **Breaking change for clients:** `POST /api/users/profile` must send `{ "name": "..." }`.
- `GET /api/users/check` and all transaction/analytics endpoints are unchanged.

---

## 2. Write-through balance cache

### Context

Expense creates need a fast balance check to reject insufficient funds without running a MongoDB aggregation on every request. Concurrent writes from the same user must not race (e.g. double-spend).

### Decision

Maintain an in-memory **`balanceCache`** keyed by `userId`:

```js
{
  [userId]: {
    balance: Number,              // net balance: total income − total expense
    status: "idle" | "processing",
    processingIdempotencyKey: string | null, // in-flight create key (POST only)
    lastUpdatedAt: Number         // Unix ms from Date.now()
  }
}
```

Behaviour:

- **Write-through:** after a successful DB write, `updateCacheBalance` adjusts `balance` immediately.
- **Concurrency lock:** `acquireUserLock` middleware atomically sets `status: "processing"` via `tryAcquireUserLock` in `balanceCache.js`. Concurrent writes with a **different** (or missing) idempotency key receive `409`.
- **Same-key pass-through:** if the lock is held and the incoming `X-Idempotency-Key` equals `processingIdempotencyKey`, the request is allowed through without taking ownership. Create-path `findOne` / unique-index (`11000`) handling returns idempotent replay. Pass-through requests do **not** register lock release.
- **Lock release:** only the lock owner registers release on `res.finish` and `res.close` (`releaseUserLock` sets `status` back to `"idle"` and clears `processingIdempotencyKey`).

Implementation lives in `src/utilis/balanceCache.js` (helpers) and `src/middleware/acquireUserLock.js`; the cache object itself is owned by `src/controllers/transactions.js`.

### Rationale

- Single-process v1 does not need Redis; in-memory state is sufficient for demo/single-instance deployment.
- Combining balance cache and lock state avoids a second concurrent structure per user.

### Trade-offs

| Benefit | Cost |
|---|---|
| Fast expense balance checks | Cache is per-process; not shared across horizontal replicas (Redis deferred to v2) |
| Simple lock model | Stale entries must be evicted manually |

---

## 3. Cache rebuild on miss (all write paths)

### Context

Originally, a full MongoDB aggregation (rebuild from DB) ran only on **POST expense** when the cache entry was missing. **PATCH**, **DELETE**, and **POST income** seeded missing entries with `{ balance: 0 }` and applied a delta — incorrect after cache eviction (24h idle) or first touch on those paths.

### Decision

Extract **`ensureBalanceCache`** and call it on **every transaction write path** after middleware acquire / before balance mutation:

| Operation | When `ensureBalanceCache` runs |
|---|---|
| POST (create) | After middleware acquire; before balance check |
| PATCH (update) | After middleware acquire |
| DELETE | After middleware acquire |
| DELETE `/lab` (bulk) | After middleware acquire |

`updateCacheBalance` also calls `ensureBalanceCache` internally so any balance adjustment self-heals on miss.

Aggregation logic (single source of truth):

```js
$match: { userId, deletedAt: null }
$group: { _id: "$type", totalAmount: { $sum: "$amount" } }
balance = incomeTotal − expenseTotal
```

### Rationale

- Cache accuracy matters for insufficient-funds checks and for consistent write-through updates.
- One helper removes duplicated aggregation code and prevents paths from diverging again.

### Trade-off

An extra aggregation on cache miss for PATCH/DELETE/income — acceptable because misses are infrequent (eviction after 24h idle, or first write after server restart).

---

## 4. Cache entry shape and eviction

### `lastUpdatedAt` as `Number`, not `Date`

**Decision:** Store `lastUpdatedAt` as milliseconds since epoch (`Date.now()`), documented as `Number` in the cache comment.

**Rationale:**

- Matches what the code actually stores (no `Date` object serialization concerns).
- Eviction in `server.js` uses simple arithmetic: `now - entry.lastUpdatedAt > TWENTY_FOUR_HOURS_MS`.

### Eviction policy

**Decision:** Hourly sweep deletes entries where `lastUpdatedAt` is older than 24 hours (or missing).

**Rationale:** Bound memory growth for long-running single-instance servers without affecting active users (their entries are refreshed on each write).

### Rebuild after eviction

After eviction, the next write for that user triggers `ensureBalanceCache` → full aggregation → correct balance before any delta is applied. No client action required.

---

## 5. Dependency injection for cache helpers

### Context

Cache utilities need `balanceCache`, `transactionModel`, and `mongoose`. Services should stay testable and not import controller-owned state directly.

### Decision

1. **Low-level functions** in `src/utilis/balanceCache.js` accept all dependencies explicitly:
   - `ensureBalanceCache(userId, balanceCache, transactionModel, mongoose)`
   - `updateCacheBalance(userId, amount, type, balanceCache, transactionModel, mongoose)`

2. **Controller wrappers** in `src/controllers/transactions.js` bind shared instances and inject into services:

   ```js
   const ensureBalanceCache = (userId) =>
       ensureBalanceCacheFn(userId, balanceCache, transactionModel, mongoose);

   const updateCacheBalance = (userId, amount, type) =>
       updateCacheBalanceFn(userId, amount, type, balanceCache, transactionModel, mongoose);
   ```

3. **Services** receive `ensureBalanceCache` and `updateCacheBalance` via the `dependencies` object — no direct import from `balanceCache.js` in `transaction.js` service.

### Rationale

- Services call simple `(userId)` / `(userId, amount, type)` signatures.
- Controller owns the singleton `balanceCache` object.
- Utils remain pure and unit-testable with mocked dependencies.

### Alternatives considered

| Option | Why not chosen |
|---|---|
| Import `ensureBalanceCache` directly in service | Couples service layer to util signatures and makes controller-owned cache harder to mock |
| Pass six arguments from every service call site | Noisy; binding at the controller is cleaner |

---

## 6. Bulk lab transaction cleanup

### Context

The frontend **Labs** section (see [`FRONTEND_LABS.md`](./FRONTEND_LABS.md)) creates many demo transactions via idempotency and concurrency exercises. Users need a way to reset lab clutter without deleting real transactions. Looping `DELETE /api/transactions/:id` per row is slow, hits rate limits, and contends with the per-user write lock.

### Decision

Add **`DELETE /api/transactions/lab`** — a scoped bulk soft-delete for the authenticated user only.

**Matching categories** (single source of truth in `src/constants/labCategories.js`):

| Category | Origin |
|---|---|
| `Idempotency Lab` | Idempotency Lab creates |
| `Concurrency Lab` | Concurrency Lab expense creates |
| `Concurrency Lab Seed` | Optional demo income before Concurrency Lab runs |

Behaviour:

1. `acquireUserLock` → same `409` model as other writes.
2. `ensureBalanceCache` → DB bulk soft-delete → force cache rebuild (preserve `processing` until response completes).
3. `updateMany` soft-delete: `{ userId, deletedAt: null, category: { $in: LAB_CATEGORIES } }`.
4. **Force cache rebuild:** `delete balanceCache[userId]` then `ensureBalanceCache(userId)` — do not loop `updateCacheBalance` per row.
5. Return `{ deletedCount, balance }`; `deletedCount: 0` is still `200` (idempotent).

Route **must** be registered before `DELETE /:transactionId` so `"lab"` is not parsed as a transaction ID (historically ObjectId; PostgreSQL branch uses UUIDv7).

### Rationale

- **Scoped, not “delete all”:** real user categories are never touched.
- **Category allowlist (v1):** no schema migration; lab UIs must use the exact category strings above.
- **Full cache rebuild after bulk delete:** avoids drift from many incremental deltas and reuses the existing aggregation in `ensureBalanceCache`.

### Alternatives considered

| Option | Why not chosen |
|---|---|
| Delete all transactions | Too destructive; one misclick wipes real data |
| Frontend loops single DELETE | Many requests, lock/rate-limit friction |
| Lab categories only (exclude seed income) | Leaves demo income behind after cleanup; poor reset UX |
| Add `source: "lab"` schema field | Heavier change; deferred until category matching becomes fragile |

### Consequences

- Frontend **Concurrency Lab** “Add demo income” must use category **`Concurrency Lab Seed`** exactly.
- [`API.md`](./API.md) documents the new endpoint; [`FRONTEND_LABS.md`](./FRONTEND_LABS.md) adds a “Clear lab data” action calling it.

---

## Related documents

- [`API.md`](./API.md) — full endpoint contract
- [`README.md`](./README.md) — setup, stack, and high-level architecture
- [`FRONTEND_LABS.md`](./FRONTEND_LABS.md) — idempotency and concurrency demos
