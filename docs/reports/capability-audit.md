# Product Capability Audit (pre-evolution baseline)

Date: 2026-11-29 · Scope: full repository read-only audit of backend (59 files, ~36.2k lines),
database layer (24/25 migrations × 3 engines, 45 tables), frontend (26 pages, 39 app
components), infrastructure (docker, CI, scripts, docs, OpenAPI flow).

## Baseline snapshot

- HEAD `03a2dcf`; concurrent uncommitted work in flight (PrioritySelect i18n refactor,
  openapi.json move to `backend/api/`, Docker/compose tweaks) — preserved untouched.
- Contract flow (enforced by `scripts/test-cross-db.sh` openapi gate):
  `api/openapi.yaml` (hand-authored) → `backend/api/openapi.json` (generated JSON,
  embedded in binary, served at `/api/v1/openapi.json`) → `frontend/src/api/schema.d.ts`
  (openapi-typescript). 126 paths / 171 operations today.
- Backend conventions: modular monolith, `db::Conn` portable SQL layer (no repo traits,
  ADR-0006), per-handler authorization with 404 non-disclosure, RFC 9457 errors,
  transactional activity/notification writes, `?`→`$N` SQL adaptation, per-engine
  embedded migrations with advisory locks + `migrate_upto` upgrade testing.
- Frontend conventions: TanStack Query server state, generated types only, i18next with
  8 namespaces × 3 locales (en/fa/fr, RTL), Radix-based shadcn primitives, Playwright
  E2E (22 spec files), vitest unit tests.
- Strengths to reuse: rules engine + transactional outbox + durable scheduler
  (7.5k lines), integration platform (8.2k lines, webhook intake/delivery/worker with
  lease/fencing + DLQ + replay), MFA/TOTP + Argon2id, guest RBAC v2 (19 granular
  grants), bounded-cardinality Prometheus metrics, cross-db Docker test matrix
  (`scripts/test-cross-db.sh`).

## Capability matrix

Status = end-to-end judgment (DB + backend + API + UI + authz + tests), per the
"not IMPLEMENTED merely because a table/endpoint/page exists" rule.

| # | Capability | DB | Backend | API | Frontend | AuthZ | Tests | Status | Missing / recommended scope |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Global Search & Advanced Filtering | LIKE-only search; no views table | per-project/team/me filters (status/priority/assignee/label/date/sort/q); no cross-entity search | partial | CommandPalette (nav + create, no live results); list filters only | per-surface checks exist | integration filters covered | **PARTIAL** | Cross-entity authorized global search (tasks/projects/users/comments/attachments/dev artifacts); advanced AND/OR filter builder with typed operators + limits; saved views (personal/team-shared, default, columns); palette live results |
| 2 | Advanced Dependencies & Scheduling | `task_dependencies` 4 types (blocks/relates_to/duplicates/causes), no lag/lead | DFS cycle check + per-project lock + opt-in pull-forward at edge creation | GET/POST/DELETE deps + graph | DependenciesPanel + DependencyGraphModal + timeline arrows | guests read-only, members manage | cycle matrix tested (E2E + integration) | **PARTIAL** | SS/FF/SF link semantics, lag/lead, propagation on date change (preview + confirm), conflict detection, dependency notifications, cross-project edges |
| 3 | Project Templates & Blueprints | `task_templates` (+subtasks 0012), no versioning | per-project task templates + from-template instantiation | partial | TemplateManager | ManageProjects | E2E template use | **PARTIAL** | Project-level blueprints (workflow, labels, custom fields, deps, milestones), immutable published versions, instantiation preview, import/export |
| 4 | Notification Inbox | notifications + pins + group_key (0021) | transactional writes, dedupe per batch, prefs (6 keys), tabs/counts/read/pin | complete for in-app | NotificationBell action center (tabs, pin, batching, time groups) | recipient-scoped | workflow notification matrix | **PARTIAL** (core IMPLEMENTED) | Deadline/overdue/dependency events, snooze, digests, delivery channels via integrations infra + delivery status/history, retention |
| 5 | Administrative Audit Log | none (activities = per-task feed) | none; `view_audit_log` grant exists with no surface | none | none | grant vocabulary only | none | **MISSING** | Append-only audit subsystem: auth/permission/integration/admin events, actor+IP+UA+before/after, redaction, team/instance scoping, retention, export |
| 6 | Capacity & Availability Planning | `users.capacity_limit` only | count-based capacity + workload endpoints + dashboard KPI | partial | CapacityPage + WorkloadPage | Manager+ | smoke/E2E | **PARTIAL** | Working hours/calendars, availability & leave periods, hour-based estimates (needs C2), allocation across projects, heatmap, forecasts, tz-aware |
| 7 | Time Tracking & Timesheets | none | none | none | none | n/a | none | **MISSING** | Worklog entity, timers, manual entries, billable/categories, edit history; weekly timesheets with explicit approval state machine |
| 8 | Forms & Request Management | none | none (only guest invite-requests) | none | none | n/a | none | **MISSING** | Form builder (typed fields, conditional visibility), request portal/queues, external requesters, request→task conversion with linkage |
| 9 | Custom Fields & Custom Views | none | none | none | none | n/a | none | **MISSING** | Typed field definitions + values with validation; must integrate into filter model (A1) and views (D3) |
| 10 | Timeline & Milestones | none | `view=timeline` list mode only | partial | TimelinePage (bar view) | guest grant view_project_timeline | E2E timeline | **PARTIAL** | Milestone entity, baselines, dependency-aware timeline, zoom/filter |
| 11 | Enterprise Identity (OIDC/SAML/SCIM/tokens) | none | sessions + TOTP only | none | none | local authz only | MFA matrix | **MISSING** | OIDC (state/nonce/PKCE), JIT provisioning, SCIM 2.0, org identity config, API tokens with scopes/expiry, break-glass |
| 12 | Backup & DR | none | none | none | none | n/a | none | **MISSING** | Engine-specific dump/verify/restore tooling + docs (RPO/RTO); app-level export complements it |
| 13 | Data Portability | none | none | none | none | n/a | none | **MISSING** | CSV/JSON import/export with dry-run, streaming, dependency/custom-field preservation |
| 14 | Retention & Lifecycle | ad-hoc (project purge, session purge) | purge endpoints only | partial | trash UI | ManageProjects | purge tests | **PARTIAL** | Policy engine for deliveries/outbox/events/notifications/audit/attachments, dry-run, legal hold, storage report |
| 15 | Observability & SysAdmin | metrics counters | /metrics (bounded cardinality), health live/ready, admin users, automation ops console | partial | AutomationOpsPage, AdminUsersPage | instance-Owner / Manager+ | automation ops E2E | **PARTIAL** | Unified system health surface (DB/worker/queue/scheduler/integration/storage/migrations), diagnostics export, retention of ops data |

## Shared infrastructure to reuse (do not duplicate)

1. `db::Conn` + `Args` + `map_unique_violation` + `ProjectDependencyLock` (portable SQL, per-project serialization).
2. Migration runner (embedded per-engine lists, autocommit marker, `migrate_upto` for upgrade tests).
3. Authorization stack: `Role::can` matrix, `require_capability`, `require_project_access`/`require_task_access`, guest `guest_has`, 404 non-disclosure, last-owner guards.
4. Outbox + dispatcher + scheduler (lease/fencing/backoff/DLQ/replay) for any background fan-out.
5. Notifications `record_batch` (dedupe, prefs, self-suppression) for all new notification events.
6. Integration runtime (AES-GCM credential envelope, provider registry, webhook worker) for delivery channels and identity providers later.
7. Activity vocabulary + in-transaction activity writes (keep distinct from the new audit log).
8. Metrics registry patterns; health endpoints; `test_db_urls()` per-engine fixtures; smoke/E2E harnesses.
9. Frontend: CommandPalette, query hooks conventions, i18n namespaces, confirm-dialog, EmptyState, existing timeline/board components.

## Program-relevant decisions

- A1 filter model must be a whitelisted field registry compiled to parameterized SQL
  (never string-interpolated), with depth/node limits mirroring `rules/limits.rs`, and
  must leave a `custom` field namespace extensible for D2 custom fields.
- New notifications events (A2) and audit events (A3) must be written in the same
  transaction as their mutations, following existing patterns.
- Every new migration: 3 engine files, upgrade-path test via `migrate_upto`, index
  verification in `tests/migrations.rs` style.
- Contract: edit `api/openapi.yaml` → regenerate `backend/api/openapi.json` →
  `npm run generate:api` → frontend types absorbed (replace the legacy `*2` bridge
  interfaces where touched).
