# Automation Platform — Phase Zero Assessment & Roadmap

Date: 2026-11-21 · Author: staff engineering (agent), under the master
engineering mandate. This document is the Phase Zero deliverable: existing
architecture assessment, domain/infrastructure inventory, gap analysis
against the automation platform specification, and the prioritized roadmap
for the remaining work. Implementation phases append their outcomes here.

## 1. Existing architecture assessment

Tasker is a **modular monolith** (Rust/Axum, one deployable backend) with a
portable SQL layer running on PostgreSQL 17 / MySQL 8.4 / SQLite through the
sqlx `Any` driver (one dialect, `?` placeholders adapted to `$N` at
execution time; per-dialect migration files under `migrations/{postgres,mysql,sqlite}`).
The frontend is React 18 + TypeScript strict + Vite + TanStack Query v5 +
Radix-based shadcn-style primitives, i18n (en/fa/fr, RTL-first, parity
checked by `scripts/check-i18n.mjs`), with API types generated from
`api/openapi.json` (`npm run generate:api`).

Authorization: ordered roles `Member < Manager < Admin < Owner`, a single
capability matrix in `authorization.rs`, team-scope resolution in SQL
(404 masking for outsiders), guests with grant-based project access, and a
dedicated unprivileged **Automation Principal** for automation-originated
effects. Observability: tracing spans, `/metrics` bounded-cardinality
Prometheus text, graceful shutdown with worker drain.

The automation subsystem that already exists (Phases 8A–8C):

| Capability | State | Where |
|---|---|---|
| Rules aggregate, immutable versions, CAS updates, archive | done | `src/rules/`, migration `0009_rules` |
| Domain events (shared store, origin policy, provenance) | done | `domain_events`, migration `0017` |
| Transactional evaluation (Option A) | done | `rules::engine::capture_and_evaluate` |
| Condition DSL (closed, typed, nested all/any/not) | done | `rules::conditions` |
| Outbox with lease/fencing/backoff-jitter/DLQ/metrics | done | `rules::outbox`, `rules::dispatcher` |
| Webhook intake (HMAC/token, 15 kB, replay-safe, state machine) | done | `integrations::webhook`, migration `0016` |
| GitHub/GitLab adapters → 7 normalized git triggers | done | `integrations/github.rs`, `gitlab.rs` |
| GitHub App identity, encrypted keys, repo sync (on-demand) | done (WIP commit pending) | `integrations/github/` |
| Artifact persistence (PRs, reviews, workflow runs, releases) + task dev links | done (WIP commit pending) | migration `0025`, `webhook/artifacts.rs`, `integrations/links.rs` |
| Integration management API + UI page | done (WIP commit pending) | `integrations/api.rs`, `IntegrationsPage.tsx` |
| Taskless automation (integration events → rule evaluation, task_id NULL) | done | migration `0024`, `outbox::execute_taskless` |
| Rules management API (task triggers only) | done | `rules::api` |
| In-app notifications w/ prefs, action center, taskless records | done | `notifications.rs`, migration `0021` |

Reliability posture (verified by the test suite): at-least-once with
constraint-driven idempotency (`UNIQUE(rule_id,event_id)`, idempotency-keyed
intents, per-action ledger), fenced claims, lease recovery that never burns
attempt budget, explicit failure classification, DLQ with audited manual
replay, bounded concurrency, graceful shutdown. Exactly-once is claimed only
for internal effects that commit effect+ledger+completion in one transaction.

## 2. Gap analysis against the automation platform specification

Priorities: P0 blocks usability, P1 core engine capability, P2 operations &
governance, P3 delivery extensions.

### P0 — product-blocking

1. **No automation UI at all.** The `/rules` API is complete and typed in
   `schema.d.ts`, but there is no page, no builder, no execution view, no
   API client wrapper. The platform's headline requirement — "users can
   build automations without writing code" — is currently unmet: rules can
   only be authored with hand-written JSON against the API.
2. **Integration rules cannot be authored.** `rules::api` parses only the
   3 task triggers; the engine evaluates the 7 git triggers
   (`evaluate_integration_event`) but no API path creates an
   integration-scoped rule. The namespace validation
   (`Condition::from_json_str_for`, `trigger_namespace`) and the taskless
   execution path already exist — the authoring gate is the only gap.
   Authoring must also enforce action compatibility up front (task-scoped
   actions on integration rules are dead-lettered at runtime today):
   `add_comment` and selector-based `send_notification` must be rejected;
   explicit-recipient `send_notification` and `send_message` allowed.
3. **No execution visibility for rules.** Per-rule history exists
   (`GET /rules/{id}/history`) but there is no team-wide execution view, no
   outbox/DLQ inspection for rule intents (deliveries have one inside the
   Integrations page), and no platform-level analytics endpoints.

### P1 — engine capability

4. **No time-based triggers or scheduler.** Every trigger is
   event-driven; there is no cron, no due-date/overdue triggers, no delayed
   execution, no "wait until". Requires a durable scheduler table, a
   worker, timezone-aware misfire policy, and stale-condition revalidation
   (a reminder scheduled on the old due date must not fire after the due
   date changed).
5. **No templating/variables.** Action bodies are literal text; the spec's
   `{{task.title}}`-style variable resolution does not exist.
6. **No task-mutation actions.** Only `add_comment` / `send_notification` /
   `send_message` (intent) exist. Spec actions like update status, assign,
   set due date, create subtask are absent. The Automation Principal and
   `origin='automation'` loop-prevention policy are already in place, so
   the safe insertion point exists.
7. **No control flow.** No delay/wait/branch/parallel/approval steps; the
   execution model is a flat, ordered action list (which the current
   persistence models cleanly).
8. **Condition operator coverage is minimal** (4 operators, 15 fields).
   No string/date/collection operators, no change-detection operators
   (`changed_from`/`changed_to` exist only implicitly via `event.previous_*`
   fields), no numeric comparisons (integration `commit_count` is compared
   as text).
9. **Trigger vocabulary is narrow** for tasks (3): no task created/completed/
   deleted/overdue/commented/labeled/due-date-changed, no project or team
   events. Each requires wiring `capture_and_evaluate` into the mutation
   paths that currently emit nothing (comment creation, PATCH of
   due-date/reporter/labels, completion transitions already emit
   `task_status_changed`).

### P2 — operations & governance

10. **No manual/test/dry-run execution** endpoint for rules.
11. **No automation analytics endpoints** (platform metrics beyond
    Prometheus internals, per-rule success/failure trends).
12. **No governance**: quotas per team, unused-automation detection,
    duplicate detection, org-level policies.
13. **Data retention**: no cleanup job for executions/intents/deliveries.

### P3 — delivery extensions

14. **`send_message` is intent-only** — no external dispatcher, no
    Slack/Telegram/email providers. The claim query intentionally excludes
    it; intents accumulate durably by design until the delivery service
    exists.
15. **No HTTP-request action** (SSRF-hardened), no webhook-call action.
16. **No template gallery** for automations (task templates exist — a
    different feature).

### Accepted gaps (deliberate, documented)

- Custom fields, email/OAuth delivery, horizontal-scale guarantees remain
  platform non-goals (ADR series); the spec's time-triggers and control
  flow must be built within the modular monolith, not as new services.
- Digests (daily/weekly) depend on the scheduler (P1-4) and are deferred
  behind it.

## 3. Technical risk assessment

- **Portable-SQL constraint.** Every new scheduler/queue mechanism must be
  expressible in the shared dialect (no `SKIP LOCKED`, no
  `RETURNING`); the guarded-UPDATE claim pattern used by both existing
  workers is the proven template.
- **MySQL row-size / BLOB traps.** Payload columns must be sized VARCHAR
  (utf8mb4 arithmetic documented in `rules-engine.md`); never SELECT a
  BOOLEAN directly.
- **Loop safety with mutation actions.** Once rules can mutate tasks
  (P1-6), the `origin='automation'` skip policy becomes load-bearing; it is
  already enforced at selection and tested.
- **Stale schedules.** Time triggers re-validate current domain state at
  fire time or must be cancelled by the mutating path; the scheduler design
  must make the revalidation contract explicit per job type.
- **UI scope.** The builder must stay within the closed DSL (no free-form
  JSON editing) so validation errors remain actionable; the DSL's strict
  422 contract maps naturally to form validation.

## 4. Prioritized roadmap

| # | Increment | Unlocks | Spec refs |
|---|---|---|---|
| 16 | Integration-rules authoring API (triggers, namespace, action compatibility) + OpenAPI | Full trigger vocabulary usable | §5.1 |
| 17 | Automation management UI: list, builder (trigger → nested conditions → actions), versions, enable/disable/archive, execution history | Non-developer authoring (DoD) | §8, §18 |
| 18 | Team execution dashboard: executions across rules, intent/DLQ inspection, replay | Operational visibility (DoD) | §13 |
| 19 | Manual test-run (validate + dry-run) endpoint and UI affordance | Safe authoring loop | §5.4 |
| 20 | Durable scheduler + time-based triggers (due-date/overdue/stale, cron schedules) with stale-condition revalidation | Proactive automation | §5.3, §11 |
| 21 | Action templating (bounded variable resolution over authorized context) | Dynamic content | §6.3 |
| 22 | Task-mutation actions via the Automation Principal (status, assign, due date, labels, subtask) | Self-acting workflows | §7.1 |
| 23 | Control flow: delay, wait-until, branch; execution steps persisted per node | Complex workflows | §7.3 |
| 24 | Condition operator expansion (dates, strings, change detection) + new task triggers (created/completed/commented/labeled/due-date-changed) | Expressiveness | §5.1, §6.1 |
| 25 | Analytics endpoints + dashboard tiles (success rate, trends, failure distribution) | Operations | §13 |
| 26 | External message delivery dispatcher (Slack/Telegram providers) consuming `send_message` intents | Communications | §7.2, §15 |
| 27 | Template gallery (curated, configurable, versioned) | Onboarding | §12 |
| 28 | Governance + retention: quotas, unused detection, cleanup jobs | Production hardening | §17 |

Each increment lands with: migration(s) when schema changes, OpenAPI +
regenerated client, backend tests (incl. cross-engine where schema is
touched), component tests, i18n (en/fa/fr), and doc updates. The WIP from
the previous session (GitHub artifacts + Integrations UI) is complete and
green (48 backend, 161 frontend tests) and is committed before increment 16.

## 6. Increment outcomes (living log)

### Increment 16 — integration-rules authoring (done)

- `rules::api` create/update/list accept both trigger vocabularies via
  `events::trigger_namespace`; integration definitions validate through
  `validate_integration_definition` (integration-only condition fields via
  `Condition::from_json_str_for`, plus `validate_taskless_actions` which
  rejects `add_comment` and selector-based recipients up front — mirroring
  the dispatcher's execution-time classification).
- OpenAPI: all rule trigger enums extended to the 10-value vocabulary;
  `RuleExecution.event_origin` gains `integration`; client regenerated.
- No migration needed (`trigger_type` columns are plain strings).
- `rules::api::PRIORITIES` was a stale hand-mirror (4 values vs the live
  6-level vocabulary) — replaced with aliases of `tasks::PRIORITIES/STATUSES`.
- Test: `integration_rules_authoring_matrix` (taskless_automation.rs) —
  API-created git rule → rejection matrix (task-scoped actions, both
  namespace directions, unknown trigger) → CAS update to v2 → real signed
  webhook → matched execution at v2 → dispatcher delivery → history with
  provenance. Backend suite green (all engines locally available).

### Increment 17 — automation management UI (done)

- `src/api/rules.ts`: typed client for all nine rule endpoints.
- `AutomationsPage` at `teams/:teamId/automations` (sidebar entry,
  admin-gated): list with trigger filter, detail with read-only condition
  summary and execution-history table, enable/disable/archive (confirm),
  versions dialog, create/edit dialog.
- `RuleConditionBuilder`: recursive all/any/not editor over the closed
  field registry (15 fields), enum/uuid/text value editors, namespace-locked;
  `revalidateForNamespace` drops invalid leaves on trigger switches.
  Server limits mirrored (depth 10, nodes 100).
- `RuleActionsBuilder`: ordered actions (max 5) with move up/down;
  taskless gates mirrored (no `add_comment`, no selector recipients on git
  triggers; explicit-user and message actions only).
- i18n: new `automations` namespace, full en/fa/fr parity
  (`scripts/check-i18n.mjs` green), `nav.automations` added; RTL-aware
  (`dir="auto"` free-text fields, logical properties).
- Tests: 8 component tests (list/detail, restricted view, create payload
  assembly, lifecycle + archive confirmation, error surfacing, builder
  namespace gates). Frontend suite 169/169.
- Known follow-up (deferred, roadmap 19): no test-run/dry-run affordance
  yet; validation errors surface only from the server 422s.

### Increment 18 — automation operations dashboard (done)

- `rules::ops`: team overview (authoritative SQL aggregations: execution
  counts, per-day series, trigger/action distributions, intent health,
  oldest-pending age), the execution explorer (server-side filters,
  pagination, stable sort), execution detail with a persisted-facts
  timeline, intent/DLQ inspection with payload redaction, and CAS-guarded
  audited DLQ replay (Owner/Admin).
- **Engine gap fixed**: execution status now rolls up atomically when all
  intents settle (`planned → completed/failed`) — the dashboard's success
  metrics were permanently zero without it.
- Frontend: `AutomationOpsPage` (overview cards, series chart, explorer,
  timeline dialog, intents/DLQ inspector with replay confirmation);
  sidebar automation entry now Manager-gated (ops reads) while authoring
  stays Owner/Admin. i18n ×3; 5 component tests; backend matrix test
  (`automation_operations_matrix`).

### Increment 19 — dry run / test run (done)

- `evaluate` delegates to the new `evaluate_traced` (single semantic
  source; equivalence pinned by unit test) — per-node traces for the UI.
- `rules::dryrun`: validation-only and full simulation over drafts and
  stored immutable versions; typed sample validation against the closed
  registry; explicit defaults/missing-field warnings; `executed: false`.
- Side-effect isolation proven by row-count deltas across seven tables
  (`dry_run_isolation_matrix`). UI: Test Run dialog in the editor (draft)
  and detail (saved version) with trace tree and planned-action preview.
  i18n ×3; contract + client regenerated.

### Increment 20 — durable scheduler (done)

- Migration 0026 (all three dialects): `schedule` trigger vocabulary,
  `schedule_triggered` event type, `automation_schedules` +
  `automation_schedule_occurrences` (occurrence identity, version pinning).
- `schedule.*` condition namespace; schedule rules author through the
  standard API with the taskless action gate.
- `rules::scheduler`: recurrence (once/daily/weekly/monthly/interval) with
  IANA timezones via `time-tz`; DST overlap → earlier instant, DST gap →
  skip to next day, month-end clamping (9 unit tests incl. real 2026 US
  transitions); durable worker inside the dispatcher loop using the same
  claim/lease/fencing pattern; occurrence identity as the idempotency
  anchor; bounded catch-up (`missed_window` skips); version pinned per
  occurrence.
- API: schedule lifecycle + occurrence history (Manager+ read,
  Owner/Admin lifecycle, audited). Dashboard: scheduler tiles + metrics.
- Frontend: schedule editor (kind/params/timezone via the existing
  TimezoneSelect), schedule card with lifecycle controls and occurrence
  history, 4 component tests. i18n ×3.
- Test: `scheduler_matrix` — end-to-end firing, pinning, idempotency,
  catch-up, pause/resume/cancel, dashboard reflection, authorization.
- Known limitation (documented, honest): cron expressions are not
  supported; the structured kinds cover the product needs (ADR-0027).

## 5. Definition of done status (living)

- [x] Triggers integrate with real domain events (task + git vocabularies)
- [x] Nested conditions evaluate deterministically with type safety
- [x] Actions typed, validated, executed with exactly-once internal effects
- [x] Duplicate events cannot cause duplicate side effects
- [x] Failed executions diagnosable (DLQ, replay, ledger, metrics)
- [x] Immutable versions, CAS conflicts detectable
- [x] Execution-time authorization via scoped principal; tenant isolation DB-enforced
- [x] Concurrent workers safe (fenced claims, leases)
- [x] Users can build automations without writing code (increment 17)
- [ ] Sequential + parallel execution ← increments 22–23
- [ ] Delayed/recurring execution survives restarts ← increment 20
- [ ] Execution dashboard ← increments 18/25
