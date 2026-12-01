-- Phase 16 WS A1: saved views (advanced filter persistence).
--
-- A saved view is a named, reusable task filter owned by one member of a
-- team. Two scopes:
--   * personal — visible and editable only by the owner;
--   * team     — visible to every team member; edits are restricted to the
--                owner and team Managers+ (ManageProjects capability).
--
-- The filter itself is a serialized condition tree (AND/OR groups over
-- whitelisted fields) validated and compiled to parameterized SQL by
-- `src/search.rs` at read time — never interpolated into SQL from client
-- input. Bounds mirror the rules engine limits: filter ≤ 4,000 chars,
-- column config ≤ 2,000 chars, depth/nodes/value-count checked in code.
--
-- `is_default` is per owner (a user's landing filter for the team); the
-- service layer enforces at most one default per (owner, team).
-- `archived_at` is a soft-archive: archived views leave the picker but stay
-- restorable until hard-deleted.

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
    is_default   BOOLEAN NOT NULL DEFAULT FALSE,
    archived_at  BIGINT NULL,
    created_at   BIGINT NOT NULL,
    updated_at   BIGINT NOT NULL,
    UNIQUE (team_id, owner_id, name)
);
CREATE INDEX idx_saved_views_team ON saved_views (team_id, scope, archived_at);
CREATE INDEX idx_saved_views_owner ON saved_views (owner_id);
