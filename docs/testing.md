# Testing

## Layers

| Layer | Location | What it covers |
| --- | --- | --- |
| Rust unit tests | `backend/src/**` | permission matrix, password/token handling, rate limiter, SQL splitter, placeholder adaptation, driver detection (13 tests) |
| Rust HTTP integration | `backend/tests/integration.rs` | security matrix (unauthenticated access, cross-team 404s, self-escalation, cross-assignment, validation shapes, subtask nesting, archival boundary, logout revocation) **plus the Phase 2 workflow/notification matrix** (submit/accept/reject permissions, reviewer independence, rejection reason, resolution consistency, stale transitions, notification generation, mention dedup, cross-user isolation) over real engines |
| API smoke | `scripts/smoke_api.sh` | 37-check end-to-end product workflow over HTTP (includes the lifecycle transition endpoint and the identity invariant) |
| Frontend unit | `frontend/src/**/*.test.tsx` | login validation/API errors, badges, empty/error states, theme toggle, toasts (11 tests) |
| End-to-end | `frontend/e2e/workflow.spec.ts`, `workflow-p2.spec.ts`, `workflow-p3.spec.ts` | real-browser workflows: drag-and-drop persistence, negative authorization, acceptance/rejection with notifications, guest grant/revoke with read-only enforcement, dependency cycle rejection, workload view, template use (21 tests total) |
| Goals domain | `backend/src/goals.rs` `domain_tests` | progress formulas (increase/decrease/boolean), clamping, invalid configs (target ranges, non-finite, boolean 0.5), mean-of-KRs goal progress, lifecycle transition table (9 tests) |
| Goals matrix | `backend/tests/integration.rs` `goals_matrix` | goal CRUD, KR CRUD + server-computed progress, activation gating, lifecycle table, cross-team owner/association rejection, guest 404s, duplicate associations, cascade semantics, activity events (all engines) |
| Recovery-code remediation | `backend/tests/integration.rs` `mfa_legacy_recovery_digests_rejected` + `mfa.rs` digest unit tests | legacy SHA-256 digests rejected at the HTTP layer; invalidation preserves MFA state; regeneration issues keyed `h1.` sets; keyed-HMAC construction, pepper separation, constant-time comparison, format tagging (ADR-0012) |
| MFA security matrix | `backend/tests/integration.rs` `mfa_security_matrix` | 14 required scenarios + additional: AES-GCM envelope roundtrip/tamper, recovery-code hashing, atomic redemption & token consumption under concurrency, replay of consumed steps, pending-token scope, rate-limit boundary (all engines) |
| Benchmarks | `backend/benches/db.rs`, `scripts/loadtest.sh` | performance baselines (see docs/performance.md) |

## Exact commands

```bash
# Backend unit + integration (SQLite always)
cd backend
cargo test

# Backend integration on ALL engines (PostgreSQL + MySQL/MariaDB servers
# must be reachable; adjust URLs as needed)
export PGPASSWORD=…  # for the bootstrap psql calls below (optional)
psql -h localhost -p 5433 -U postgres -qc "DROP DATABASE IF EXISTS tasker_it;" \
                              -qc "CREATE DATABASE tasker_it;"
mariadb -h 127.0.0.1 -P 3307 -u root -p… -e "DROP DATABASE IF EXISTS tasker_it; CREATE DATABASE tasker_it;"
TASKER_TEST_PG_URL="postgres://postgres:…@localhost:5433/tasker_it" \
TASKER_TEST_MYSQL_URL="mysql://root:…@127.0.0.1:3307/tasker_it" \
cargo test

# Lints and formatting
cargo fmt --check
cargo clippy --all-targets   # zero-warning policy

# API smoke (server must be running)
scripts/smoke_api.sh http://localhost:8081 admin@example.com 'super-secure-pass-1'

# Frontend
cd frontend
npm run typecheck
npx vitest run
npm run build

# End-to-end (builds frontend, starts a fresh server, runs Playwright)
scripts/e2e.sh
```

## Engine matrix verification (local Docker)

The supported server engines are validated against real containers — never
SQLite or MariaDB substitutes, and not only whatever version happens to be
installed locally:

| Engine | Required image | Published loopback port |
| --- | --- | --- |
| PostgreSQL | `postgres:17` | 55432 |
| MySQL | `mysql:8.4` | 53306 |
| SQLite | bundled sqlx driver | — (temp file per test) |

### One-command validation

```bash
scripts/test-cross-db.sh
```

This is the authoritative full-matrix gate. It runs, in order: the migration
integrity suite (`backend/tests/migrations.rs` — fresh install, upgrade paths
from pre-integration and immediately-preceding schemas, idempotent re-run,
transactional rollback property, concurrent migrator serialization, embedded
list vs. disk parity), the full HTTP integration matrix, the integration API,
taskless automation, webhook, GitHub/GitLab integration, and development
analytics suites — each against PostgreSQL 17, MySQL 8.4, and SQLite — then
`cargo fmt --check`, `cargo clippy --all-targets --all-features -- -D
warnings`, OpenAPI contract consistency (regenerating `openapi.json` from
`openapi.yaml` and `schema.d.ts` from `openapi.json` and diffing against the
committed artifacts), and the frontend typecheck, Vitest, and production
build gates.

Requirements: Docker Engine with Compose v2 (`docker compose`), roughly
4 GB free disk for images and build caches, and no other service bound to
the two loopback ports above (override with `TASKER_TEST_PORT_PG` /
`TASKER_TEST_PORT_MYSQL`).

### Focused modes

```bash
scripts/test-cross-db.sh --only pg         # one database: pg | mysql | sqlite
scripts/test-cross-db.sh --only migrations # migration suite on all engines
scripts/test-cross-db.sh --only checks     # fmt + clippy + OpenAPI gates
scripts/test-cross-db.sh --only frontend   # typecheck + vitest + build
scripts/test-cross-db.sh --keep-containers # leave the DB containers up for debugging
```

The runner returns a non-zero exit code when any mandatory gate fails. Full
output of every suite is preserved under `${TMPDIR:-/tmp}/tasker-test-logs/<suite>.log`;
the tail of a failing suite is echoed to the console. Cleanup removes only
the `tasker-test` compose project (containers + volumes) — never unrelated
Docker resources. The repository is mounted read-only into the build
containers; build caches live in `${TMPDIR:-/tmp}/tasker-build`.

### How the engines are provisioned

`docker-compose.test.yml` starts `postgres:17` and `mysql:8.4` with
health checks on loopback-only ports. Tests never use the published
databases directly: `backend/tests/common_db.rs` connects with the
`TASKER_TEST_PG_URL` / `TASKER_TEST_MYSQL_URL` admin URLs and creates a
uniquely named database per test invocation, so suites are isolated by
construction and parallel runs cannot collide. `Database::migrate()` applies
the full embedded migration history per dialect (tracked in
`schema_migrations`); see `docs/database-support.md` for the portable-SQL
constraints that make one codebase serve all three engines.

### Migration verification

`backend/tests/migrations.rs` runs against every configured engine:

- **Fresh install**: full history applies cleanly; `schema_migrations`
  records exactly the embedded version list; core/artifact/automation tables
  and representative indexes exist; BIGINT epoch and artifact `number`
  round-trips are exact; app router initializes on the migrated schema; a
  re-run of `migrate()` is a verified no-op.
- **Upgrades**: the schema is built at `0022` (pre-integration-expansion) and
  at `0024` (immediately preceding) with fixture data, then the full runner
  finishes the remaining migrations on the populated database — data
  preservation and new-object presence are asserted.
- **Failure semantics**: DDL inside a rolled-back transaction leaves nothing
  behind (the property every non-`tasker:autocommit` migration relies on);
  concurrent `migrate()` calls serialize through the driver-appropriate lock.
- **Parity**: the embedded per-driver lists must match `migrations/<driver>/`
  on disk exactly, byte for byte.

## CI

`.github/workflows/ci.yml` runs on every push/PR: Rust fmt/clippy/tests,
frontend typecheck/lint/tests/build, OpenAPI lint, and (on `main`) the
three-engine integration job with services. Playwright E2E runs via
`scripts/e2e.sh` where a runner with browsers is available.

## Fixtures and isolation

Integration tests create per-run UUID-suffixed databases (SQLite files,
fresh Postgres/MySQL databases) and UUID-suffixed users, so runs are
independent and cleanup-free by construction. E2E always starts from a
fresh bootstrapped database (`scripts/e2e-server.sh` deletes the SQLite
file first).
