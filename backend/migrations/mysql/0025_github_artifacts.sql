-- Phase 8C (Workstream 2): development artifacts — see
-- migrations/sqlite/0025_github_artifacts.sql for the rationale. Column
-- sizing follows the utf8mb4 InnoDB row-limit conventions (VARCHAR widths
-- bounded; epoch columns BIGINT). Boolean flags are SMALLINT 0/1: the sqlx
-- Any driver cannot decode MySQL's TINY/BOOLEAN wire type AT ALL (verified
-- empirically against MySQL 8.4 — both aliases report ColumnType::Tiny and
-- sqlx-mysql 0.8's Any mapping supports only Short/Long/LongLong), so every
-- boolean-shaped column in the MySQL dialect is SMALLINT, which decodes as
-- i64 without casts.

ALTER TABLE integration_repositories
    ADD COLUMN owner VARCHAR(255) NULL,
    ADD COLUMN default_branch VARCHAR(255) NULL,
    ADD COLUMN visibility VARCHAR(16) NULL,
    ADD COLUMN is_archived SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN synced_at BIGINT NULL,
    ADD COLUMN sync_status VARCHAR(32) NULL,
    ADD COLUMN last_sync_error VARCHAR(500) NULL;

ALTER TABLE integration_credentials
    ADD COLUMN app_id VARCHAR(64) NULL,
    ADD COLUMN installation_id VARCHAR(64) NULL,
    -- VARCHAR, not TEXT: MySQL TEXT decodes as BLOB through the sqlx Any
    -- driver and cannot be read back as String. The envelope for an RSA-2048
    -- PKCS#8 PEM (~1.9 KB) fits comfortably in 5000 characters (4096-key
    -- PEMs ~4.3 KB).
    ADD COLUMN app_private_key_encrypted VARCHAR(5000) NULL;

CREATE TABLE integration_pull_requests (
    id              CHAR(36) NOT NULL,
    repository_row_id CHAR(36) NOT NULL,
    external_pr_id  VARCHAR(64) NOT NULL,
    number          BIGINT NOT NULL,
    title           VARCHAR(500) NULL,
    author_login    VARCHAR(255) NULL,
    source_branch   VARCHAR(255) NULL,
    target_branch   VARCHAR(255) NULL,
    state           VARCHAR(16) NOT NULL,
    is_merged       SMALLINT NOT NULL DEFAULT 0,
    is_draft        SMALLINT NOT NULL DEFAULT 0,
    head_sha        VARCHAR(64) NULL,
    base_sha        VARCHAR(64) NULL,
    html_url        VARCHAR(500) NULL,
    provider_created_at BIGINT NULL,
    provider_updated_at BIGINT NULL,
    provider_merged_at  BIGINT NULL,
    provider_closed_at  BIGINT NULL,
    synced_at       BIGINT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_integration_prs_repo_number (repository_row_id, number),
    CONSTRAINT fk_integration_prs_repo FOREIGN KEY (repository_row_id)
        REFERENCES integration_repositories (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_integration_prs_state CHECK (state IN ('open', 'closed', 'merged')),
    CONSTRAINT chk_integration_prs_merged CHECK (is_merged IN (0, 1)),
    CONSTRAINT chk_integration_prs_draft CHECK (is_draft IN (0, 1))
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE INDEX idx_integration_prs_repo ON integration_pull_requests (repository_row_id, number);

CREATE TABLE integration_pull_request_reviews (
    id              CHAR(36) NOT NULL,
    pr_row_id       CHAR(36) NOT NULL,
    external_review_id VARCHAR(64) NOT NULL,
    reviewer_login  VARCHAR(255) NULL,
    state           VARCHAR(32) NOT NULL,
    submitted_at_provider BIGINT NULL,
    synced_at       BIGINT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_integration_reviews_pr (pr_row_id, external_review_id),
    CONSTRAINT fk_integration_reviews_pr FOREIGN KEY (pr_row_id)
        REFERENCES integration_pull_requests (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_integration_reviews_state CHECK (state IN
        ('approved', 'changes_requested', 'commented', 'dismissed', 'pending'))
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE TABLE integration_workflow_runs (
    id              CHAR(36) NOT NULL,
    repository_row_id CHAR(36) NOT NULL,
    external_run_id VARCHAR(64) NOT NULL,
    run_attempt     BIGINT NOT NULL DEFAULT 1,
    workflow_name   VARCHAR(255) NULL,
    branch          VARCHAR(255) NULL,
    head_sha        VARCHAR(64) NULL,
    actor_login     VARCHAR(255) NULL,
    status          VARCHAR(16) NOT NULL,
    conclusion      VARCHAR(16) NULL,
    run_started_at_provider BIGINT NULL,
    run_updated_at_provider BIGINT NULL,
    synced_at       BIGINT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_integration_runs_key (repository_row_id, external_run_id, run_attempt),
    CONSTRAINT fk_integration_runs_repo FOREIGN KEY (repository_row_id)
        REFERENCES integration_repositories (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_integration_runs_status CHECK (status IN ('queued', 'in_progress', 'completed')),
    CONSTRAINT chk_integration_runs_conclusion CHECK (conclusion IS NULL OR conclusion IN
        ('success', 'failure', 'cancelled', 'neutral', 'skipped', 'timed_out', 'unknown'))
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE TABLE integration_releases (
    id              CHAR(36) NOT NULL,
    repository_row_id CHAR(36) NOT NULL,
    external_release_id VARCHAR(64) NOT NULL,
    tag_name        VARCHAR(255) NULL,
    name            VARCHAR(255) NULL,
    is_prerelease   SMALLINT NOT NULL DEFAULT 0,
    is_draft        SMALLINT NOT NULL DEFAULT 0,
    author_login    VARCHAR(255) NULL,
    html_url        VARCHAR(500) NULL,
    published_at_provider BIGINT NULL,
    synced_at       BIGINT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_integration_releases_key (repository_row_id, external_release_id),
    CONSTRAINT fk_integration_releases_repo FOREIGN KEY (repository_row_id)
        REFERENCES integration_repositories (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_integration_releases_pre CHECK (is_prerelease IN (0, 1)),
    CONSTRAINT chk_integration_releases_draft CHECK (is_draft IN (0, 1))
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE TABLE task_development_links (
    id              CHAR(36) NOT NULL,
    task_id         CHAR(36) NOT NULL,
    team_id         CHAR(36) NOT NULL,
    integration_id  CHAR(36) NOT NULL,
    artifact_type   VARCHAR(32) NOT NULL,
    artifact_row_id CHAR(36) NOT NULL,
    linked_by       CHAR(36) NULL,
    created_at      BIGINT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_task_dev_links (task_id, artifact_type, artifact_row_id),
    CONSTRAINT fk_task_dev_links_task FOREIGN KEY (task_id)
        REFERENCES tasks (id) ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT fk_task_dev_links_team FOREIGN KEY (team_id)
        REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_task_dev_links_integration FOREIGN KEY (integration_id)
        REFERENCES integrations (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_task_dev_links_user FOREIGN KEY (linked_by)
        REFERENCES users (id) ON DELETE SET NULL ON UPDATE RESTRICT,
    CONSTRAINT chk_task_dev_links_type CHECK (artifact_type IN
        ('pull_request', 'workflow_run', 'release'))
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE INDEX idx_task_dev_links_task ON task_development_links (task_id, created_at);
CREATE INDEX idx_integration_prs_state ON integration_pull_requests (repository_row_id, state);
CREATE INDEX idx_workflow_runs_sha ON integration_workflow_runs (head_sha);
