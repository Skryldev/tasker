-- Phase 16 WS A1: saved views (advanced filter persistence).
-- See the PostgreSQL variant for the model narrative. MySQL dialect rules:
-- ids CHAR(36), booleans SMALLINT, JSON payloads are bounded VARCHARs
-- (TEXT decodes as BLOB through the portable Any driver).

CREATE TABLE saved_views (
    id           CHAR(36) PRIMARY KEY,
    team_id      CHAR(36) NOT NULL,
    owner_id     CHAR(36) NOT NULL,
    name         VARCHAR(120) NOT NULL,
    scope        VARCHAR(10) NOT NULL DEFAULT 'personal',
    filter_json  VARCHAR(4000) NOT NULL,
    sort         VARCHAR(32) NULL,
    order_dir    VARCHAR(4) NULL,
    columns_json VARCHAR(2000) NULL,
    is_default   SMALLINT NOT NULL DEFAULT 0,
    archived_at  BIGINT NULL,
    created_at   BIGINT NOT NULL,
    updated_at   BIGINT NOT NULL,
    UNIQUE KEY uq_saved_views_name (team_id, owner_id, name),
    CONSTRAINT fk_saved_views_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
    CONSTRAINT fk_saved_views_owner FOREIGN KEY (owner_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT chk_saved_views_scope CHECK (scope IN ('personal', 'team'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_saved_views_team ON saved_views (team_id, scope, archived_at);
CREATE INDEX idx_saved_views_owner ON saved_views (owner_id);
