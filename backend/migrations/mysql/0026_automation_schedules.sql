-- Increment 20: durable scheduler and time-based automation (MySQL).
-- See migrations/postgres/0026_automation_schedules.sql for the full
-- rationale; this file mirrors it in the MySQL dialect (named fk_/chk_/
-- uq_ constraints, CHAR(36) ids, utf8mb4-safe sizing).

ALTER TABLE domain_events
    DROP CHECK chk_domain_events_event_type,
    ADD CONSTRAINT chk_domain_events_event_type CHECK (event_type IN
        ('task_status_changed', 'task_priority_changed', 'task_assigned',
         'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
         'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
         'git_release_published', 'schedule_triggered'));

ALTER TABLE rules
    DROP CHECK chk_rules_trigger_type,
    ADD CONSTRAINT chk_rules_trigger_type CHECK (trigger_type IN
        ('task_status_changed', 'task_priority_changed', 'task_assigned',
         'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
         'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
         'git_release_published', 'schedule'));

ALTER TABLE rule_versions
    DROP CHECK chk_rule_versions_trigger_type,
    ADD CONSTRAINT chk_rule_versions_trigger_type CHECK (trigger_type IN
        ('task_status_changed', 'task_priority_changed', 'task_assigned',
         'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
         'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
         'git_release_published', 'schedule'));

ALTER TABLE rule_executions
    DROP CHECK chk_rule_executions_trigger_type,
    ADD CONSTRAINT chk_rule_executions_trigger_type CHECK (trigger_type IN
        ('task_status_changed', 'task_priority_changed', 'task_assigned',
         'git_push', 'git_pull_request_opened', 'git_pull_request_merged',
         'git_pull_request_closed', 'git_branch_created', 'git_branch_deleted',
         'git_release_published', 'schedule'));

CREATE TABLE automation_schedules (
    id               CHAR(36) PRIMARY KEY,
    rule_id          CHAR(36) NOT NULL,
    team_id          CHAR(36) NOT NULL,
    definition       VARCHAR(2000) NOT NULL,
    timezone         VARCHAR(64) NOT NULL,
    state            VARCHAR(16) NOT NULL DEFAULT 'active',
    next_due_at      BIGINT NULL,
    last_fired_at    BIGINT NULL,
    claim_token      CHAR(64) NULL,
    worker_id        VARCHAR(64) NULL,
    claimed_at       BIGINT NULL,
    lease_expires_at BIGINT NULL,
    created_by       CHAR(36) NOT NULL,
    created_at       BIGINT NOT NULL,
    updated_at       BIGINT NOT NULL,
    CONSTRAINT fk_automation_schedules_rule FOREIGN KEY (rule_id)
        REFERENCES rules (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_automation_schedules_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_automation_schedules_creator FOREIGN KEY (created_by)
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT uq_automation_schedules_rule UNIQUE (rule_id),
    CONSTRAINT chk_automation_schedules_state CHECK
        (state IN ('active', 'paused', 'completed', 'cancelled')),
    CONSTRAINT chk_automation_schedules_fence CHECK
        ((claim_token IS NULL) = (lease_expires_at IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE INDEX idx_automation_schedules_due ON automation_schedules (state, next_due_at);
CREATE INDEX idx_automation_schedules_team ON automation_schedules (team_id);

CREATE TABLE automation_schedule_occurrences (
    id              CHAR(36) PRIMARY KEY,
    schedule_id     CHAR(36) NOT NULL,
    team_id         CHAR(36) NOT NULL,
    rule_id         CHAR(36) NOT NULL,
    rule_version    BIGINT NOT NULL,
    scheduled_at    BIGINT NOT NULL,
    state           VARCHAR(8) NOT NULL,
    skip_reason     VARCHAR(64) NULL,
    execution_id    CHAR(36) NULL,
    materialized_at BIGINT NOT NULL,
    fired_at        BIGINT NULL,
    CONSTRAINT fk_schedule_occurrences_schedule FOREIGN KEY (schedule_id)
        REFERENCES automation_schedules (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_schedule_occurrences_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_schedule_occurrences_execution FOREIGN KEY (execution_id)
        REFERENCES rule_executions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_schedule_occurrences_version FOREIGN KEY (rule_id, rule_version)
        REFERENCES rule_versions (rule_id, version) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT uq_schedule_occurrences_identity UNIQUE (schedule_id, scheduled_at),
    CONSTRAINT chk_schedule_occurrences_state CHECK (state IN ('fired', 'skipped'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE INDEX idx_schedule_occurrences_schedule
    ON automation_schedule_occurrences (schedule_id, scheduled_at);
CREATE INDEX idx_schedule_occurrences_team
    ON automation_schedule_occurrences (team_id, scheduled_at);
