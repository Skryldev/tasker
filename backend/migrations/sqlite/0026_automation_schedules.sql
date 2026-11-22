-- tasker:autocommit
-- Increment 20: durable scheduler and time-based automation.
--
-- What changes:
--   * domain_events.event_type gains 'schedule_triggered' (origin stays in
--     {'user','automation','integration'} — scheduled events are
--     origin='automation', taskless, with no integration provenance);
--   * rules / rule_versions / rule_executions trigger_type gains 'schedule'
--     (a scheduled rule's condition references the schedule.* namespace);
--   * new automation_schedules table: one durable schedule per rule with
--     the next-due cursor, lifecycle state, and outbox-style claim/lease
--     fencing fields;
--   * new automation_schedule_occurrences table: immutable per-instance
--     history with occurrence identity UNIQUE(schedule_id, scheduled_at) —
--     the idempotency anchor for duplicate worker claims and crash replays.
--
-- SQLite CHECK constraints cannot be altered in place: the four rule tables
-- are rebuilt using the established copy -> drop -> rename pattern under
-- PRAGMA foreign_keys = OFF (crash-window analysis in 0005/0017/0024; the
-- same fail-closed windows apply). The rebuilds mirror the current shapes
-- exactly (0017 provenance columns, 0024 nullable task_id) and only widen
-- the CHECK lists.

PRAGMA foreign_keys = OFF;

-- ---- domain_events: event_type gains 'schedule_triggered' ----
CREATE TABLE domain_events_new (
    id                   TEXT PRIMARY KEY,
    event_type           TEXT NOT NULL
        CHECK (event_type IN ('task_status_changed', 'task_priority_changed', 'task_assigned',
                              'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
                              'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
                              'git_release_published', 'schedule_triggered')),
    schema_version       INTEGER NOT NULL DEFAULT 1,
    team_id              TEXT NOT NULL REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    task_id              TEXT,
    actor_id             TEXT REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    previous_state       TEXT,
    new_state            TEXT,
    origin               TEXT NOT NULL CHECK (origin IN ('user', 'automation', 'integration')),
    causing_execution_id TEXT REFERENCES rule_executions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    occurred_at          INTEGER NOT NULL,
    integration_id       TEXT REFERENCES integrations (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    source_delivery_id   TEXT REFERENCES webhook_deliveries (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CHECK (
        (origin = 'integration')
        = (integration_id IS NOT NULL AND source_delivery_id IS NOT NULL)
    )
);

INSERT INTO domain_events_new
    (id, event_type, schema_version, team_id, task_id, actor_id, previous_state, new_state,
     origin, causing_execution_id, occurred_at, integration_id, source_delivery_id)
SELECT id, event_type, schema_version, team_id, task_id, actor_id, previous_state, new_state,
       origin, causing_execution_id, occurred_at, integration_id, source_delivery_id
FROM domain_events;

DROP TABLE domain_events;

ALTER TABLE domain_events_new RENAME TO domain_events;

CREATE INDEX idx_domain_events_task ON domain_events (task_id, occurred_at);
CREATE INDEX idx_domain_events_team ON domain_events (team_id, occurred_at);
CREATE INDEX idx_domain_events_causing ON domain_events (causing_execution_id);
CREATE UNIQUE INDEX uq_domain_events_delivery ON domain_events (source_delivery_id);

-- ---- rules: trigger_type gains 'schedule' ----
CREATE TABLE rules_new (
    id              TEXT PRIMARY KEY,
    team_id         TEXT NOT NULL REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    name            TEXT NOT NULL,
    description     TEXT,
    trigger_type    TEXT NOT NULL
        CHECK (trigger_type IN ('task_status_changed', 'task_priority_changed', 'task_assigned',
                                'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
                                'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
                                'git_release_published', 'schedule')),
    enabled         INTEGER NOT NULL DEFAULT 0,
    current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version >= 1),
    condition_json  TEXT NOT NULL,
    actions_json    TEXT NOT NULL,
    created_by      TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    archived_at     INTEGER,
    UNIQUE (team_id, name)
);

INSERT INTO rules_new
    (id, team_id, name, description, trigger_type, enabled, current_version,
     condition_json, actions_json, created_by, created_at, updated_at, archived_at)
SELECT id, team_id, name, description, trigger_type, enabled, current_version,
       condition_json, actions_json, created_by, created_at, updated_at, archived_at
FROM rules;

DROP TABLE rules;

ALTER TABLE rules_new RENAME TO rules;

CREATE INDEX idx_rules_trigger_enabled ON rules (trigger_type, enabled);

-- ---- rule_versions: trigger_type gains 'schedule' ----
CREATE TABLE rule_versions_new (
    rule_id        TEXT NOT NULL,
    version        INTEGER NOT NULL CHECK (version >= 1),
    trigger_type   TEXT NOT NULL
        CHECK (trigger_type IN ('task_status_changed', 'task_priority_changed', 'task_assigned',
                                'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
                                'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
                                'git_release_published', 'schedule')),
    condition_json TEXT NOT NULL,
    actions_json   TEXT NOT NULL,
    created_by     TEXT NOT NULL REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    created_at     INTEGER NOT NULL,
    PRIMARY KEY (rule_id, version)
);

INSERT INTO rule_versions_new
    (rule_id, version, trigger_type, condition_json, actions_json, created_by, created_at)
SELECT rule_id, version, trigger_type, condition_json, actions_json, created_by, created_at
FROM rule_versions;

DROP TABLE rule_versions;

ALTER TABLE rule_versions_new RENAME TO rule_versions;

-- ---- rule_executions: trigger_type gains 'schedule' (task_id stays NULLable) ----
CREATE TABLE rule_executions_new (
    id               TEXT PRIMARY KEY,
    rule_id          TEXT NOT NULL REFERENCES rules (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    rule_version     INTEGER NOT NULL,
    event_id         TEXT NOT NULL REFERENCES domain_events (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    team_id          TEXT NOT NULL REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    task_id          TEXT,
    trigger_type     TEXT NOT NULL
        CHECK (trigger_type IN ('task_status_changed', 'task_priority_changed', 'task_assigned',
                                'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
                                'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
                                'git_release_published', 'schedule')),
    condition_result TEXT NOT NULL CHECK (condition_result IN ('matched', 'not_matched')),
    status           TEXT NOT NULL DEFAULT 'planned'
        CHECK (status IN ('planned', 'completed', 'failed')),
    planned_actions  TEXT,
    error_category   TEXT,
    error_detail     TEXT,
    created_at       INTEGER NOT NULL,
    completed_at     INTEGER,
    UNIQUE (rule_id, event_id),
    FOREIGN KEY (rule_id, rule_version)
        REFERENCES rule_versions (rule_id, version) ON DELETE RESTRICT ON UPDATE RESTRICT
);

INSERT INTO rule_executions_new
    (id, rule_id, rule_version, event_id, team_id, task_id, trigger_type, condition_result,
     status, planned_actions, error_category, error_detail, created_at, completed_at)
SELECT id, rule_id, rule_version, event_id, team_id, task_id, trigger_type, condition_result,
       status, planned_actions, error_category, error_detail, created_at, completed_at
FROM rule_executions;

DROP TABLE rule_executions;

ALTER TABLE rule_executions_new RENAME TO rule_executions;

CREATE INDEX idx_rule_executions_event ON rule_executions (event_id);
CREATE INDEX idx_rule_executions_team_created ON rule_executions (team_id, created_at);
CREATE INDEX idx_rule_executions_task_created ON rule_executions (task_id, created_at);

-- ---- automation_schedules ----
CREATE TABLE automation_schedules (
    id               TEXT PRIMARY KEY,
    rule_id          TEXT NOT NULL UNIQUE
                     REFERENCES rules (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    team_id          TEXT NOT NULL
                     REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    definition       TEXT NOT NULL,
    timezone         TEXT NOT NULL,
    state            TEXT NOT NULL DEFAULT 'active'
                     CHECK (state IN ('active', 'paused', 'completed', 'cancelled')),
    next_due_at      INTEGER,
    last_fired_at    INTEGER,
    claim_token      TEXT,
    worker_id        TEXT,
    claimed_at       INTEGER,
    lease_expires_at INTEGER,
    created_by       TEXT NOT NULL
                     REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    CHECK ((claim_token IS NULL) = (lease_expires_at IS NULL))
);

CREATE INDEX idx_automation_schedules_due ON automation_schedules (state, next_due_at);
CREATE INDEX idx_automation_schedules_team ON automation_schedules (team_id);

-- ---- automation_schedule_occurrences ----
CREATE TABLE automation_schedule_occurrences (
    id              TEXT PRIMARY KEY,
    schedule_id     TEXT NOT NULL
                    REFERENCES automation_schedules (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    team_id         TEXT NOT NULL
                    REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    rule_id         TEXT NOT NULL,
    rule_version    INTEGER NOT NULL,
    scheduled_at    INTEGER NOT NULL,
    state           TEXT NOT NULL
                    CHECK (state IN ('fired', 'skipped')),
    skip_reason     TEXT,
    execution_id    TEXT
                    REFERENCES rule_executions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    materialized_at INTEGER NOT NULL,
    fired_at        INTEGER,
    UNIQUE (schedule_id, scheduled_at),
    FOREIGN KEY (rule_id, rule_version)
        REFERENCES rule_versions (rule_id, version) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX idx_schedule_occurrences_schedule
    ON automation_schedule_occurrences (schedule_id, scheduled_at);
CREATE INDEX idx_schedule_occurrences_team
    ON automation_schedule_occurrences (team_id, scheduled_at);

PRAGMA foreign_keys = ON;
