-- Phase 9: Advanced profile + advanced team settings (MySQL/MariaDB dialect).
-- See migrations/sqlite/0010_profile_team_settings.sql for the full rationale.
-- VARCHAR lengths mirror the application limits. The avatar data URL is
-- VARCHAR(15000), NOT MEDIUMTEXT: TEXT/MEDIUMTEXT travel the MySQL wire as
-- the Blob type, which the sqlx Any driver cannot decode as String — every
-- SELECT touching the column fails. VARCHAR(15000) (~11KB binary avatar)
-- is the largest value that fits the users/teams InnoDB 65535-byte row
-- budget once every VARCHAR column is summed; larger
-- (PostgreSQL/SQLite keep the full 2MB TEXT capacity).

ALTER TABLE users ADD COLUMN username VARCHAR(32) NULL;
ALTER TABLE users ADD COLUMN bio VARCHAR(600) NULL;
ALTER TABLE users ADD COLUMN timezone VARCHAR(64) NULL;
ALTER TABLE users ADD COLUMN avatar VARCHAR(11000) NULL;
ALTER TABLE users ADD COLUMN notification_prefs VARCHAR(255) NULL;

CREATE UNIQUE INDEX idx_users_username ON users (username);

ALTER TABLE teams ADD COLUMN timezone VARCHAR(64) NULL;
ALTER TABLE teams ADD COLUMN avatar VARCHAR(11000) NULL;
ALTER TABLE teams ADD COLUMN archived_at BIGINT NULL;
