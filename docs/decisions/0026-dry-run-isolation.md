# ADR-0026: Dry Run execution isolation

Date: 2026-11-22 · Status: accepted

## Context

Increment 19 requires safe rule testing: validation-only and full
simulation without any production side effect. The danger: a second,
simplified evaluator drifting from production semantics.

## Decision

1. **One evaluator, two views.** `Condition::evaluate` now delegates to
   `Condition::evaluate_traced` — a single semantic source. The trace
   mirrors the tree (all/any/not/compare with per-node results and the
   resolved context value). A unit test pins `evaluate == evaluate_traced().0`
   across a condition battery, so the dry-run path cannot diverge from
   production evaluation.
2. **Simulation = pure computation.** The dry-run handlers only SELECT
   (stored rules/versions); every other artifact is computed in memory:
   no task writes, no notifications, no comments, no outbox intents, no
   execution rows, no rule lifecycle changes, no HTTP I/O. The response
   carries `executed: false` explicitly. Isolation is enforced by the
   backend's code structure, not a client flag.
3. **Typed sample input.** Samples are maps of closed-registry condition
   fields to string|null values, validated per field kind (enum vocabularies,
   UUID parse, 255-char bound). Unknown keys are rejected. Absent fields
   evaluate as missing (None semantics); the always-required task fields
   (`task.status`, `task.priority`) default explicitly with a warning, and
   every condition-referenced field missing from the sample is reported.
4. **Validation findings are 200, not 422.** Rule-definition validation
   errors come back as `valid: false` + structured `errors[]` (the dry run
   exists to surface them); request-shape errors (unknown mode, invalid
   sample) remain standard 422s.
5. **Draft and stored surfaces.** `POST /teams/{team_id}/rules/dry-run`
   simulates an unsaved draft (never persisted); `POST /rules/{rule_id}/dry-run`
   simulates a stored immutable version (default: current; explicit version
   supported). Both require `ManageRules` (Owner/Admin).
6. **No persistence.** Simulations are not stored — no separate retention
   model, no risk of simulations leaking into execution history or metrics.

## Consequences

- Zero-divergence guarantee between tested and production semantics.
- Side-effect isolation is provable by row-count deltas around every call
  (`dry_run_isolation_matrix` asserts identical counts across all seven
  tables the pipeline could touch).
- Simulations are cheap (bounded by the DSL caps) and abuse-resistant
  (Owner/Admin only, no state to clean up).
