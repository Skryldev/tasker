-- Phase 8C (Workstream 2): development artifacts for the GitHub integration.
--
-- Provider-neutral artifact tables keyed by immutable provider identifiers
-- (never by names), scoped to the registered repository row (which anchors
-- the team through integration_repositories). Boolean state uses INTEGER
-- 0/1 so every dialect decodes as i64 without casts (see the 0014-era
-- boolean lessons on PostgreSQL native BOOLEAN).
--
-- Upsert semantics live in the application layer:
-- integrations/webhook/artifacts.rs enforces last-seen-wins with provider
-- timestamps (an old webhook must never overwrite newer synchronized state)
-- and UNIQUE(...) constraints are the concurrency backstop.

ALTER TABLE integration_repositories ADD COLUMN owner TEXT;
ALTER TABLE integration_repositories ADD COLUMN default_branch TEXT;
ALTER TABLE integration_repositories ADD COLUMN visibility TEXT;
ALTER TABLE integration_repositories ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE integration_repositories ADD COLUMN synced_at BIGINT;
ALTER TABLE integration_repositories ADD COLUMN sync_status TEXT;
ALTER TABLE integration_repositories ADD COLUMN last_sync_error TEXT;

ALTER TABLE integration_credentials ADD COLUMN app_id TEXT;
ALTER TABLE integration_credentials ADD COLUMN installation_id TEXT;
ALTER TABLE integration_credentials ADD COLUMN app_private_key_encrypted TEXT;

CREATE TABLE integration_pull_requests (
    id              TEXT PRIMARY KEY,
    repository_row_id TEXT NOT NULL REFERENCES integration_repositories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    external_pr_id  TEXT NOT NULL,
    number          INTEGER NOT NULL,
    title           TEXT,
    author_login    TEXT,
    source_branch   TEXT,
    target_branch   TEXT,
    state           TEXT NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
    is_merged       INTEGER NOT NULL DEFAULT 0 CHECK (is_merged IN (0, 1)),
    is_draft        INTEGER NOT NULL DEFAULT 0 CHECK (is_draft IN (0, 1)),
    head_sha        TEXT,
    base_sha        TEXT,
    html_url        TEXT,
    provider_created_at BIGINT,
    provider_updated_at BIGINT,
    provider_merged_at  BIGINT,
    provider_closed_at  BIGINT,
    synced_at       BIGINT NOT NULL,
    UNIQUE (repository_row_id, number)
);

CREATE INDEX idx_integration_prs_repo ON integration_pull_requests (repository_row_id, number);

CREATE TABLE integration_pull_request_reviews (
    id              TEXT PRIMARY KEY,
    pr_row_id       TEXT NOT NULL REFERENCES integration_pull_requests (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    external_review_id TEXT NOT NULL,
    reviewer_login  TEXT,
    state           TEXT NOT NULL CHECK (state IN ('approved', 'changes_requested', 'commented', 'dismissed', 'pending')),
    submitted_at_provider BIGINT,
    synced_at       BIGINT NOT NULL,
    UNIQUE (pr_row_id, external_review_id)
);

CREATE TABLE integration_workflow_runs (
    id              TEXT PRIMARY KEY,
    repository_row_id TEXT NOT NULL REFERENCES integration_repositories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    external_run_id TEXT NOT NULL,
    run_attempt     INTEGER NOT NULL DEFAULT 1,
    workflow_name   TEXT,
    branch          TEXT,
    head_sha        TEXT,
    actor_login     TEXT,
    status          TEXT NOT NULL CHECK (status IN ('queued', 'in_progress', 'completed')),
    conclusion      TEXT CHECK (conclusion IS NULL OR conclusion IN
        ('success', 'failure', 'cancelled', 'neutral', 'skipped', 'timed_out', 'unknown')),
    run_started_at_provider BIGINT,
    run_updated_at_provider BIGINT,
    synced_at       BIGINT NOT NULL,
    UNIQUE (repository_row_id, external_run_id, run_attempt)
);

CREATE TABLE integration_releases (
    id              TEXT PRIMARY KEY,
    repository_row_id TEXT NOT NULL REFERENCES integration_repositories (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    external_release_id TEXT NOT NULL,
    tag_name        TEXT,
    name            TEXT,
    is_prerelease   INTEGER NOT NULL DEFAULT 0 CHECK (is_prerelease IN (0, 1)),
    is_draft        INTEGER NOT NULL DEFAULT 0 CHECK (is_draft IN (0, 1)),
    author_login    TEXT,
    html_url        TEXT,
    published_at_provider BIGINT,
    synced_at       BIGINT NOT NULL,
    UNIQUE (repository_row_id, external_release_id)
);

CREATE TABLE task_development_links (
    id              TEXT PRIMARY KEY,
    task_id         TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE ON UPDATE RESTRICT,
    team_id         TEXT NOT NULL REFERENCES teams (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    integration_id  TEXT NOT NULL REFERENCES integrations (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    artifact_type   TEXT NOT NULL CHECK (artifact_type IN ('pull_request', 'workflow_run', 'release')),
    artifact_row_id TEXT NOT NULL,
    linked_by       TEXT REFERENCES users (id) ON DELETE SET NULL ON UPDATE RESTRICT,
    created_at      BIGINT NOT NULL,
    UNIQUE (task_id, artifact_type, artifact_row_id)
);

CREATE INDEX idx_task_dev_links_task ON task_development_links (task_id, created_at);
CREATE INDEX idx_integration_prs_state ON integration_pull_requests (repository_row_id, state);
CREATE INDEX idx_workflow_runs_sha ON integration_workflow_runs (head_sha);
