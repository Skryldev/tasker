-- Phase 16 WS A1: saved views (advanced filter persistence).
-- See the PostgreSQL variant for the model narrative.

CREATE TABLE saved_views (
    id           TEXT PRIMARY KEY,
    team_id      TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    owner_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    scope        TEXT NOT NULL DEFAULT 'personal'
        CHECK (scope IN ('personal', 'team')),
    filter_json  TEXT NOT NULL,
    sort         TEXT NULL,
    order_dir    TEXT NULL,
    columns_json TEXT NULL,
    is_default   INTEGER NOT NULL DEFAULT 0,
    archived_at  INTEGER NULL,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    UNIQUE (team_id, owner_id, name)
);
CREATE INDEX idx_saved_views_team ON saved_views (team_id, scope, archived_at);
CREATE INDEX idx_saved_views_owner ON saved_views (owner_id);
