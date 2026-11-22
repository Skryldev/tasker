# ADR-0025: Automation Operations Dashboard data architecture

Date: 2026-11-22 · Status: accepted

## Context

Increment 18 requires team-scoped operational visibility over the
automation engine: execution health, intent processing, DLQ inspection,
and guarded recovery. The engine already persists everything needed
(`rule_executions`, `automation_outbox`, `rule_action_results`,
`domain_events`), but nothing aggregates it, and execution-level status
never reflected intent outcomes (rows stayed `planned` forever).

## Decision

1. **No new tables.** Every dashboard metric aggregates the authoritative
   tables directly (`GROUP BY` over indexed columns; daily series via the
   portable integer bucket `created_at / 86400000`). No caching layer, no
   materialized views, no client-side computation of operational metrics.
2. **Execution status roll-up.** When every intent of an execution reaches
   a terminal state (`delivered`/`dead_letter`), the execution atomically
   transitions `planned → completed` (all delivered) or `failed` (any
   dead-letter), inside the settling worker's transaction
   (`outbox::roll_up_execution_status`, called from `complete_intent` and
   `record_failure`). Pre-existing historical rows are not migrated.
3. **Payload redaction.** Intent payloads are deliberately not exposed by
   the operations API (they may carry notification/message content);
   diagnostics are limited to the bounded, sanitized `last_error_*` fields.
   The idempotency key (SHA-256 hex) is safe to expose.
4. **Timeline = persisted facts only.** The execution timeline is built
   exclusively from persisted timestamps (event occurrence, execution
   creation, ledger rows, intent completions); derived values (`duration_ms`)
   are marked as derived. No synthetic lifecycle events are fabricated.
5. **Permissions mirror the existing boundary.** Reads: Manager and above
   (same as rule execution history). DLQ replay: `ManageRules`
   (Owner/Admin), CAS-guarded (`WHERE status='dead_letter'`, concurrent
   replays converge with 409), prior failure history preserved in the audit
   trail (`automation_intent_replayed` activity record) and the response.
6. **Route scope.** All operations endpoints are team-scoped
   (`/teams/{team_id}/automation/...`) with membership resolved in SQL;
   outsiders/guests receive the standard 404.

## Consequences

- The dashboard is always consistent with the engine (same transaction).
- The roll-up makes execution-level success/failure rates meaningful;
  legacy `planned` rows remain honest (they simply predate the roll-up).
- DLQ recovery reuses the outbox machinery — no parallel recovery system.
