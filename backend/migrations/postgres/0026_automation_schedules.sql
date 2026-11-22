-- Increment 20: durable scheduler and time-based automation.
--
-- Extends the shared vocabularies with the `schedule` trigger and the
-- `schedule_triggered` domain event, and adds two tables:
--
--   automation_schedules            one per rule (UNIQUE(rule_id)); the
--                                   durable schedule definition, its
--                                   lifecycle state, the next-due cursor,
--                                   and transient claim/lease fields using
--                                   the same fencing invariant as the
--                                   outbox (a row carries claim fields iff
--                                   it is claimed).
--   automation_schedule_occurrences immutable per-instance history with
--                                   occurrence identity UNIQUE(schedule_id,
--                                   scheduled_at): the idempotency anchor
--                                   that makes duplicate worker claims and
--                                   crash-replays converge. Each fired
--                                   occurrence pins the exact rule version
--                                   executed (composite FK to
--                                   rule_versions); skipped occurrences
--                                   record the catch-up policy decision.
--
-- All schedule/occurrence times are epoch milliseconds UTC; wall-clock
-- recurrence semantics (IANA timezone, DST policies) live in
-- rules::scheduler::recurrence and are documented in ADR-0027.

ALTER TABLE domain_events DROP CONSTRAINT domain_events_event_type_check;
ALTER TABLE domain_events ADD CONSTRAINT domain_events_event_type_check
    CHECK (event_type IN ('task_status_changed', 'task_priority_changed', 'task_assigned',
                          'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
                          'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
                          'git_release_published',
                          'schedule_triggered'));

ALTER TABLE rules DROP CONSTRAINT rules_trigger_type_check;
ALTER TABLE rules ADD CONSTRAINT rules_trigger_type_check
    CHECK (trigger_type IN ('task_status_changed', 'task_priority_changed', 'task_assigned',
                            'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
                            'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
                            'git_release_published',
                            'schedule'));

ALTER TABLE rule_versions DROP CONSTRAINT rule_versions_trigger_type_check;
ALTER TABLE rule_versions ADD CONSTRAINT rule_versions_trigger_type_check
    CHECK (trigger_type IN ('task_status_changed', 'task_priority_changed', 'task_assigned',
                            'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
                            'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
                            'git_release_published',
                            'schedule'));

ALTER TABLE rule_executions DROP CONSTRAINT rule_executions_trigger_type_check;
ALTER TABLE rule_executions ADD CONSTRAINT rule_executions_trigger_type_check
    CHECK (trigger_type IN ('task_status_changed', 'task_priority_changed', 'task_assigned',
                            'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
                            'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
                            'git_release_published',
                            'schedule'));

CREATE TABLE automation_schedules (
    id               TEXT PRIMARY KEY,
    rule_id          TEXT NOT NULL UNIQUE
                     REFERENCES rules (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    team_id          TEXT NOT NULL
                     REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    -- Serialized recurrence definition (kind + parameters), validated by
    -- rules::scheduler before storage and re-validated at fire time.
    definition       TEXT NOT NULL,
    -- IANA timezone identifier; wall-clock kinds resolve in this zone.
    timezone         TEXT NOT NULL,
    state            TEXT NOT NULL DEFAULT 'active'
                     CHECK (state IN ('active', 'paused', 'completed', 'cancelled')),
    -- UTC epoch-ms cursor: the next occurrence the worker materializes.
    -- NULL for terminal schedules (completed/cancelled).
    next_due_at      BIGINT,
    last_fired_at    BIGINT,
    -- Transient claim/lease fields (same fencing shape as the outbox).
    claim_token      TEXT,
    worker_id        TEXT,
    claimed_at       BIGINT,
    lease_expires_at BIGINT,
    created_by       TEXT NOT NULL
                     REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    created_at       BIGINT NOT NULL,
    updated_at       BIGINT NOT NULL,
    -- Fencing invariant: a claimed row carries a lease deadline.
    CHECK ((claim_token IS NULL) = (lease_expires_at IS NULL))
);

CREATE INDEX idx_automation_schedules_due ON automation_schedules (state, next_due_at);
CREATE INDEX idx_automation_schedules_team ON automation_schedules (team_id);

CREATE TABLE automation_schedule_occurrences (
    id              TEXT PRIMARY KEY,
    schedule_id     TEXT NOT NULL
                    REFERENCES automation_schedules (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    team_id         TEXT NOT NULL
                    REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    rule_id         TEXT NOT NULL,
    rule_version    BIGINT NOT NULL,
    -- UTC epoch-ms instant this occurrence represents.
    scheduled_at    BIGINT NOT NULL,
    state           TEXT NOT NULL
                    CHECK (state IN ('fired', 'skipped')),
    -- Bounded catch-up policy reason for skipped occurrences.
    skip_reason     TEXT,
    execution_id    TEXT
                    REFERENCES rule_executions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    materialized_at BIGINT NOT NULL,
    fired_at        BIGINT,
    -- Occurrence identity: duplicate worker claims and crash replays
    -- converge on this constraint.
    UNIQUE (schedule_id, scheduled_at),
    FOREIGN KEY (rule_id, rule_version)
        REFERENCES rule_versions (rule_id, version) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX idx_schedule_occurrences_schedule
    ON automation_schedule_occurrences (schedule_id, scheduled_at);
CREATE INDEX idx_schedule_occurrences_team
    ON automation_schedule_occurrences (team_id, scheduled_at);
