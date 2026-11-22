# ADR-0027: Durable scheduler and time-based automation

Date: 2026-11-22 · Status: accepted

## Context

Increment 20 adds time-based triggers: one-time schedules, delayed
execution, recurring automation. Requirements: survive restarts and
deployments, coordinate concurrent workers, prevent duplicate firings,
define deterministic rule-version semantics, handle timezones and DST,
bound catch-up after downtime. Constraint: one execution pipeline — no
parallel job framework, no in-memory scheduling.

## Decision

1. **Schedules are a trigger, not a subsystem.** The trigger vocabulary
   gains `schedule` (condition namespace `schedule.*`: `schedule_id`,
   `occurrence_at`, and the constant `firing=true` for always-fire rules).
   Scheduled rules author through the same rules API with the same
   taskless action-compatibility gate; a scheduled rule without an active
   schedule simply never fires (dormant, documented).
2. **Firing goes through the standard pipeline.** The materializer never
   executes actions. Each firing creates — in one transaction — a
   `schedule_triggered` domain event (`origin='automation'`, taskless,
   provenance-free by construction), a rule execution (condition evaluated
   against the occurrence context), and the standard outbox intents with
   the standard idempotency keys. Retries, DLQ, the ledger, history, and
   the dashboard behave identically to every other execution source.
3. **One worker.** The materializer runs inside the existing rules
   dispatcher poll cycle (before intent claiming) — one pipeline, one
   background loop, no new worker lifecycle to operate.
4. **Two tables.** `automation_schedules` (one per rule, `UNIQUE(rule_id)`):
   definition JSON, IANA timezone, lifecycle state
   (`active/paused/completed/cancelled`), the `next_due_at` cursor, and
   outbox-style claim/lease fencing fields with the same CHECK invariant.
   `automation_schedule_occurrences`: immutable per-instance history with
   occurrence identity `UNIQUE(schedule_id, scheduled_at)` — the
   idempotency anchor making duplicate claims and crash replays converge.
5. **Version pinning at occurrence creation.** A firing occurrence pins
   `rule.current_version` at materialization (composite FK to
   `rule_versions`); the execution cites that exact version. A concurrent
   rule update therefore never changes what a due occurrence executes —
   the version is fixed per occurrence and recorded in history.
6. **Claiming.** Due schedules are claimed by a guarded per-row UPDATE
   (`state='active' AND next_due_at <= now AND claim_token IS NULL`) with a
   lease; every subsequent update is predicated on the claim token. Lease
   recovery never burns anything (there is no attempt budget to burn — the
   occurrence identity already prevents duplication).
7. **Catch-up policy (bounded).** Occurrences due earlier than
   `now − catchup_window_ms` (default 1 h, `TASKER_SCHEDULER_CATCHUP_WINDOW_MS`)
   are recorded as `skipped` (reason `missed_window`) — never silently
   dropped, never replayed unbounded. At most
   `TASKER_SCHEDULER_MAX_OCCURRENCES` (default 8) occurrences per schedule
   per cycle bound catch-up loops after long downtime. The default policy
   is "execute the missed occurrences that fall inside the window, skip the
   rest".
8. **Time semantics.** Instants are epoch-ms UTC. Wall-clock kinds
   (`daily`/`weekly`/`monthly`) resolve in the schedule's IANA timezone
   (validated against the bundled tz database via `time-tz`, ADR-justified
   dependency):
   - **DST overlap** (fall-back, a local time that happens twice): the
     EARLIER instant.
   - **DST gap** (spring-forward, a local time that does not exist): the
     day's occurrence is SKIPPED — the next one is the same wall clock on
     the following day. Shifting a nonexistent instant by an offset cannot
     produce a wall clock that ever existed; skipping is honest and robust.
   - **Month-end clamp**: day 31 fires on the last day of shorter months.
   - **Interval**: pure duration arithmetic (no DST semantics), documented.
   - **Cron**: deliberately not supported (no dependency, no semantics to
     half-implement); the structured kinds cover the product needs and the
     API documents the limitation.
9. **Management API.** `GET/PUT/DELETE /rules/{rule_id}/schedule`,
   `POST .../pause`, `POST .../resume`, `GET .../occurrences` — reads
   Manager+, lifecycle Owner/Admin (ManageRules), team-scoped, audited via
   the activity trail.
10. **Observability.** Bounded counters on `/metrics`
    (`tasker_scheduler_occurrences_fired_total`, `_skipped_total`,
    `_leases_recovered_total`, `_stale_rejections_total`) plus a scheduler
    section in the operations overview (active/paused/due-now/next fire).

## Alternatives considered

- **Standalone scheduler crate/process** (e.g. tokio-cron-scheduler): a
  second pipeline, second failure domain, no shared idempotency story —
  rejected (spec constraint: no parallel execution engine).
- **Cron via the `cron` crate**: chrono-typed API on a `time`-based
  codebase, plus the same DST questions; the structured kinds cover the
  requirements with far less surface — rejected for v1, noted as future.
- **Hand-rolled tz handling**: DST correctness is a hard requirement and
  cannot be hand-rolled against a moving IANA database — `time-tz` (2 kB
  dependency, bundled tzdata) is the justified choice.

## Consequences

- Scheduled execution inherits every reliability guarantee of the engine
  (leases, fencing, idempotent intents, DLQ, ledger, metrics) for free.
- Missed occurrences are accounted for honestly (`skipped` rows), never
  fabricated.
- The scheduler fails *safe*: a crash between claim and fire loses nothing
  (the cursor only advances in the same transaction as the firing), and a
  crash after the transaction commits cannot re-fire (occurrence identity).
