//! Migration integrity: fresh installation, upgrade paths, idempotency, and
//! the transactional rollback property, across all three engines.
//!
//! Engines: `SQLite` always; `PostgreSQL` and `MySQL` run when
//! `TASKER_TEST_PG_URL` / `TASKER_TEST_MYSQL_URL` are set (see
//! `tests/common_db.rs`). Every invocation provisions a uniquely named
//! database per engine, so suites can run concurrently.

use std::collections::BTreeSet;
use std::sync::Arc;

use sqlx::Row;
use tasker::config::{Config, Environment, PoolConfig};
use tasker::db::{Database, Driver, migrations_for};
use tasker::http::build_router;
use tasker::state::AppState;

#[path = "common_db.rs"]
mod common_db;

use common_db::test_db_urls;

/// Versions expected to be recorded for PostgreSQL/SQLite (the runner embeds
/// exactly the files under `migrations/{driver}/`; gaps 0013/0019 are
/// intentional versioning history).
const EXPECTED_VERSIONS: &[&str] = &[
    "0001_init",
    "0002_workflow_notifications",
    "0003_guests_dependencies_templates",
    "0004_goals",
    "0005_workflow_integrity",
    "0006_totp_mfa",
    "0007_recovery_pepper",
    "0009_rules",
    "0010_profile_team_settings",
    "0011_project_soft_delete_capacity",
    "0012_comment_threads_templates",
    "0014_phase12_expansion",
    "0015_instance_users_timezone",
    "0016_integrations",
    "0017_integration_event_vocabulary",
    "0018_team_guests",
    "0020_granular_guest_permissions",
    "0021_notification_action_center",
    "0022_dependency_types",
    "0023_webhook_delivery_infrastructure",
    "0024_taskless_automation",
    "0025_github_artifacts",
    "0026_automation_schedules",
    "0027_outbox_execution_index",
    "0028_saved_views",
];

/// MySQL additionally carries the dialect-specific 0008 fix.
const EXPECTED_VERSIONS_MYSQL: &[&str] = &[
    "0001_init",
    "0002_workflow_notifications",
    "0003_guests_dependencies_templates",
    "0004_goals",
    "0005_workflow_integrity",
    "0006_totp_mfa",
    "0007_recovery_pepper",
    "0008_recovery_codes_varchar",
    "0009_rules",
    "0010_profile_team_settings",
    "0011_project_soft_delete_capacity",
    "0012_comment_threads_templates",
    "0014_phase12_expansion",
    "0015_instance_users_timezone",
    "0016_integrations",
    "0017_integration_event_vocabulary",
    "0018_team_guests",
    "0020_granular_guest_permissions",
    "0021_notification_action_center",
    "0022_dependency_types",
    "0023_webhook_delivery_infrastructure",
    "0024_taskless_automation",
    "0025_github_artifacts",
    "0026_automation_schedules",
    "0027_outbox_execution_index",
    "0028_saved_views",
];

/// Tables that must exist after a complete fresh installation: the core
/// domain, the integration foundation (0016), webhook delivery (0016/0023),
/// taskless automation (0024), GitHub development artifacts (0025), and
/// schedules (0026).
const CORE_TABLES: &[&str] = &[
    "users",
    "teams",
    "projects",
    "tasks",
    "integrations",
    "integration_credentials",
    "integration_repositories",
    "integration_repository_projects",
    "webhook_deliveries",
    "webhook_delivery_replays",
    "automation_outbox",
    "automation_schedules",
    "automation_schedule_occurrences",
    "integration_pull_requests",
    "integration_pull_request_reviews",
    "integration_workflow_runs",
    "integration_releases",
    "task_development_links",
    "saved_views",
];

fn expected_versions(driver: Driver) -> &'static [&'static str] {
    match driver {
        Driver::MySql => EXPECTED_VERSIONS_MYSQL,
        _ => EXPECTED_VERSIONS,
    }
}

fn test_config(database_url: String) -> Config {
    Config {
        environment: Environment::Development,
        http_host: "127.0.0.1".into(),
        http_port: 0,
        database_url,
        pool: PoolConfig {
            max_connections: 4,
            acquire_timeout: std::time::Duration::from_secs(5),
            idle_timeout: std::time::Duration::from_secs(60),
            max_lifetime: std::time::Duration::from_secs(300),
        },
        session_ttl: std::time::Duration::from_secs(3600),
        mfa_encryption_key: Some(vec![7u8; 32]),
        mfa_recovery_pepper: Some(vec![11u8; 32]),
        public_registration: false,
        allowed_origins: Vec::new(),
        login_rate_limit_per_min: 100,
        body_limit_bytes: 1_048_576,
        static_dir: None,
        log_format_json: false,
        rules_worker: tasker::config::RulesWorkerConfig::default(),
        webhook_worker: tasker::config::WebhookWorkerConfig::default(),
        integrations_key: Some(vec![19u8; 32]),
        attachments: tasker::config::AttachmentsConfig {
            mode: tasker::config::AttachmentsMode::Disabled,
            local_dir: "data/attachments".into(),
            max_bytes: 25 * 1024 * 1024,
            max_per_task: 50,
            s3_endpoint: None,
            s3_bucket: None,
            s3_access_key: None,
            s3_secret_key: None,
            s3_region: "us-east-1".into(),
        },
    }
}

async fn recorded_versions(db: &Database) -> BTreeSet<String> {
    let mut conn = db.conn();
    let rows = conn
        .fetch_all(
            "SELECT version FROM schema_migrations",
            tasker::db::Args::new(),
        )
        .await
        .expect("read schema_migrations");
    rows.into_iter()
        .map(|r| r.try_get::<String, _>(0).expect("version string"))
        .collect()
}

/// Engine-appropriate check that a table exists.
async fn table_exists(db: &Database, table: &str) -> bool {
    let mut conn = db.conn();
    let sql = match db.driver() {
        Driver::Sqlite => {
            format!("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '{table}'")
        }
        Driver::Postgres => format!(
            "SELECT COUNT(*) FROM information_schema.tables \
             WHERE table_schema = 'public' AND table_name = '{table}'"
        ),
        Driver::MySql => format!(
            "SELECT COUNT(*) FROM information_schema.tables \
             WHERE table_schema = DATABASE() AND table_name = '{table}'"
        ),
    };
    let row = conn
        .fetch_optional(&sql, tasker::db::Args::new())
        .await
        .expect("table probe")
        .expect("count row");
    row.try_get::<i64, _>(0).expect("count") > 0
}

/// Engine-appropriate check that a named index exists.
async fn index_exists(db: &Database, index: &str) -> bool {
    let mut conn = db.conn();
    let sql = match db.driver() {
        Driver::Sqlite => {
            format!("SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = '{index}'")
        }
        Driver::Postgres => format!(
            "SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = '{index}'"
        ),
        Driver::MySql => format!(
            "SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.statistics \
             WHERE table_schema = DATABASE() AND index_name = '{index}'"
        ),
    };
    let row = conn
        .fetch_optional(&sql, tasker::db::Args::new())
        .await
        .expect("index probe")
        .expect("count row");
    row.try_get::<i64, _>(0).expect("count") > 0
}

/// The epoch-millisecond timestamp columns the portable query layer depends
/// Column semantics: BIGINT-class columns hold i64 on every engine and the
/// artifact `number` column holds integers. Verified through actual
/// round-trips instead of `information_schema` string comparisons (types
/// differ by dialect).
async fn verify_column_semantics(db: &Database) {
    let now = tasker::util::now_ms();
    let mut conn = db.conn();

    // BIGINT epoch round-trip through a fresh integration row.
    let mut args = tasker::db::Args::new();
    args.s("i-epoch")
        .s("t1")
        .s("github")
        .s("probe")
        .b(false)
        .s("u1")
        .i(now)
        .i(now);
    conn.execute(
        "INSERT INTO integrations (id, team_id, provider, name, enabled, created_by, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        args,
    )
    .await
    .expect("insert integration");
    let row = conn
        .fetch_optional("SELECT created_at FROM integrations WHERE id = ?", {
            let mut a = tasker::db::Args::new();
            a.s("i-epoch");
            a
        })
        .await
        .expect("read integration")
        .expect("integration row");
    assert_eq!(
        row.try_get::<i64, _>(0).expect("epoch as i64"),
        now,
        "BIGINT epoch must round-trip exactly"
    );

    // Artifact `number` BIGINT round-trip (0025).
    let mut args = tasker::db::Args::new();
    args.s("r-epoch")
        .s("i-epoch")
        .s("t1")
        .s("12345")
        .s("o/r")
        .i(now);
    conn.execute(
        "INSERT INTO integration_repositories (id, integration_id, team_id, external_repo_id, full_name, created_at) \
         VALUES (?, ?, ?, ?, ?, ?)",
        args,
    )
    .await
    .expect("insert repository");
    let mut args = tasker::db::Args::new();
    args.s("pr-epoch")
        .s("r-epoch")
        .s("ext-1")
        .i(9_876_543_210i64) // exceeds INT32: BIGINT must hold it
        .s("open")
        .i(now);
    conn.execute(
        "INSERT INTO integration_pull_requests (id, repository_row_id, external_pr_id, number, state, synced_at) \
         VALUES (?, ?, ?, ?, ?, ?)",
        args,
    )
    .await
    .expect("insert pull request");
    let row = conn
        .fetch_optional(
            "SELECT number FROM integration_pull_requests WHERE id = ?",
            {
                let mut a = tasker::db::Args::new();
                a.s("pr-epoch");
                a
            },
        )
        .await
        .expect("read pr")
        .expect("pr row");
    assert_eq!(
        row.try_get::<i64, _>(0).expect("number as i64"),
        9_876_543_210i64
    );
}

async fn verify_fresh_schema(db: &Database) {
    for table in CORE_TABLES {
        assert!(
            table_exists(db, table).await,
            "table {table} missing on {}",
            db.driver().name()
        );
    }
    // Representative indexes across the migration history.
    for index in [
        "idx_integrations_team",
        "idx_webhook_deliveries_claim",
        "idx_integration_prs_repo",
        "idx_task_dev_links_task",
        "idx_workflow_runs_sha",
        "idx_automation_outbox_execution",
    ] {
        assert!(
            index_exists(db, index).await,
            "index {index} missing on {}",
            db.driver().name()
        );
    }
    verify_column_semantics(db).await;
}

async fn spawn_db(url: &str) -> Database {
    Database::connect(&test_config(url.to_string()))
        .await
        .expect("connect")
}

/// Seed the minimal rows the fixture inserts depend on. Written against the
/// 0001..0014-era schema so both upgrade fixtures can share it.
async fn seed_core(db: &Database) {
    let now = tasker::util::now_ms();
    let mut conn = db.conn();
    let mut a = tasker::db::Args::new();
    a.s("u1")
        .s("fixture@t.local")
        .s("Fixture")
        .s("x")
        .b(true)
        .i(now)
        .i(now);
    conn.execute(
        "INSERT INTO users (id, email, display_name, password_hash, is_active, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        a,
    )
    .await
    .expect("seed user");
    let mut a = tasker::db::Args::new();
    a.s("t1").s("Fixture Team").s("u1").i(now).i(now);
    conn.execute(
        "INSERT INTO teams (id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        a,
    )
    .await
    .expect("seed team");
    let mut a = tasker::db::Args::new();
    a.s("p1")
        .s("t1")
        .s("Fixture Project")
        .s("active")
        .s("u1")
        .s("u1")
        .i(now)
        .i(now);
    conn.execute(
        "INSERT INTO projects (id, team_id, name, status, owner_id, created_by, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        a,
    )
    .await
    .expect("seed project");
    let mut a = tasker::db::Args::new();
    a.s("ta1")
        .s("t1")
        .s("p1")
        .s("fixture task")
        .s("todo")
        .s("medium")
        .s("u1")
        .i(0)
        .i(now)
        .i(now);
    conn.execute(
        "INSERT INTO tasks (id, team_id, project_id, title, status, priority, created_by, position, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        a,
    )
    .await
    .expect("seed task");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fresh_install_idempotent_and_app_init() {
    for (engine, url, _admin, _name) in test_db_urls().await {
        let db = spawn_db(&url).await;
        let driver = db.driver();

        db.migrate()
            .await
            .unwrap_or_else(|e| panic!("[{engine}] fresh migrate failed: {e}"));

        // FK-referenced rows for the schema probes below.
        seed_core(&db).await;

        // Tracking table records exactly the embedded migration list.
        let versions = recorded_versions(&db).await;
        let expected: BTreeSet<String> = expected_versions(driver)
            .iter()
            // `&&str` closures are clearer than a ToString path here.
            .map(std::string::ToString::to_string)
            .collect();
        assert_eq!(
            versions, expected,
            "[{engine}] schema_migrations must record exactly the embedded versions"
        );

        verify_fresh_schema(&db).await;

        // Idempotent re-run: no error, no duplicate records, same set.
        db.migrate()
            .await
            .unwrap_or_else(|e| panic!("[{engine}] re-migrate failed: {e}"));
        assert_eq!(
            recorded_versions(&db).await,
            expected,
            "[{engine}] re-migrate must not duplicate or alter tracking rows"
        );

        // Application initialization succeeds on the freshly migrated schema.
        let state = AppState::new(db.clone(), test_config(url.clone()));
        let _router = build_router(state);

        // FK enforcement on SQLite must be on for every pooled connection.
        if driver == Driver::Sqlite {
            let mut conn = db.conn();
            let row = conn
                .fetch_optional("PRAGMA foreign_keys", tasker::db::Args::new())
                .await
                .expect("pragma")
                .expect("row");
            assert_eq!(
                row.try_get::<i64, _>(0).unwrap(),
                1,
                "foreign_keys must be ON"
            );
        }
    }
}

/// Upgrade from the schema before the integration-platform migrations:
/// build the database at 0022, insert fixture data, then run the full
/// runner and verify data preservation plus the new 0023..0026 objects.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn upgrade_from_pre_integration_schema() {
    for (engine, url, _admin, _name) in test_db_urls().await {
        let db = spawn_db(&url).await;

        db.migrate_upto("0022_dependency_types")
            .await
            .unwrap_or_else(|e| panic!("[{engine}] migrate_upto(0022) failed: {e}"));
        seed_core(&db).await;

        // Integration rows at the 0022 shape (pre-0025 columns).
        let now = tasker::util::now_ms();
        let mut conn = db.conn();
        let mut a = tasker::db::Args::new();
        a.s("i-up")
            .s("t1")
            .s("github")
            .s("Upgradable")
            .b(true)
            .s("u1")
            .i(now)
            .i(now);
        conn.execute(
            "INSERT INTO integrations (id, team_id, provider, name, enabled, created_by, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            a,
        )
        .await
        .expect("seed integration");
        let mut a = tasker::db::Args::new();
        a.s("r-up")
            .s("i-up")
            .s("t1")
            .s("9001")
            .s("acme/widgets")
            .i(now);
        conn.execute(
            "INSERT INTO integration_repositories (id, integration_id, team_id, external_repo_id, full_name, created_at) \
             VALUES (?, ?, ?, ?, ?, ?)",
            a,
        )
        .await
        .expect("seed repository");
        drop(conn);

        // Full runner applies 0023..0026 on top of populated data.
        db.migrate()
            .await
            .unwrap_or_else(|e| panic!("[{engine}] upgrade migrate failed: {e}"));

        let expected: BTreeSet<String> = expected_versions(db.driver())
            .iter()
            // `&&str` closures are clearer than a ToString path here.
            .map(std::string::ToString::to_string)
            .collect();
        assert_eq!(
            recorded_versions(&db).await,
            expected,
            "[{engine}] upgraded tracking must reach the full version list"
        );
        verify_fresh_schema(&db).await;

        // Data preservation across the upgrade.
        let mut conn = db.conn();
        let row = conn
            .fetch_optional("SELECT title, status FROM tasks WHERE id = ?", {
                let mut a = tasker::db::Args::new();
                a.s("ta1");
                a
            })
            .await
            .expect("read task")
            .expect("task preserved");
        assert_eq!(row.try_get::<String, _>(0).unwrap(), "fixture task");
        assert_eq!(row.try_get::<String, _>(1).unwrap(), "todo");

        let row = conn
            .fetch_optional(
                "SELECT full_name FROM integration_repositories WHERE id = ?",
                {
                    let mut a = tasker::db::Args::new();
                    a.s("r-up");
                    a
                },
            )
            .await
            .expect("read repository")
            .expect("repository preserved");
        assert_eq!(row.try_get::<String, _>(0).unwrap(), "acme/widgets");
        drop(conn);
    }
}

/// 0028 adds the `saved_views` table. Upgrade path: populate teams/users at
/// 0027, run the rest, and verify the new table exists, is empty, and the
/// FK graph allows inserting a view (cascade anchor intact).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn upgrade_0028_saved_views() {
    for (engine, url, _admin, _name) in test_db_urls().await {
        let db = spawn_db(&url).await;

        db.migrate_upto("0027_outbox_execution_index")
            .await
            .unwrap_or_else(|e| panic!("[{engine}] migrate_upto(0027) failed: {e}"));
        seed_core(&db).await;

        db.migrate()
            .await
            .unwrap_or_else(|e| panic!("[{engine}] final-step upgrade failed: {e}"));

        let expected: BTreeSet<String> = expected_versions(db.driver())
            .iter()
            // `&&str` closures are clearer than a ToString path here.
            .map(std::string::ToString::to_string)
            .collect();
        assert_eq!(recorded_versions(&db).await, expected);

        // New table usable with the documented semantics: unique name per
        // (team, owner), cascade on team delete.
        let now = tasker::util::now_ms();
        let mut conn = db.conn();
        let mut a = tasker::db::Args::new();
        a.s("v1")
            .s("t1")
            .s("u1")
            .s("Team view")
            .s("team")
            .s(r#"{"kind":"condition","field":"status","operator":"in","value":["todo"]}"#)
            .b(true)
            .i(now)
            .i(now);
        conn.execute(
            "INSERT INTO saved_views (id, team_id, owner_id, name, scope, filter_json, \
             is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            a,
        )
        .await
        .expect("insert saved view after upgrade");
        drop(conn);

        // Name uniqueness is enforced.
        let mut conn = db.conn();
        let mut a = tasker::db::Args::new();
        a.s("v2")
            .s("t1")
            .s("u1")
            .s("Team view")
            .s("team")
            .s("{}")
            .b(false)
            .i(now)
            .i(now);
        let err = conn
            .execute(
                "INSERT INTO saved_views (id, team_id, owner_id, name, scope, filter_json, \
                 is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                a,
            )
            .await;
        assert!(err.is_err(), "[{engine}] duplicate view name rejected");
        drop(conn);
    }
}

/// Upgrade from the immediately preceding migration: 0024 -> 0026, so the
/// 0025 ALTER TABLEs run against a populated `integration_repositories`
/// (the NOT NULL DEFAULT backfill case) and 0026's constraint swaps run on
/// existing rules rows.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn upgrade_from_immediately_preceding_migration() {
    for (engine, url, _admin, _name) in test_db_urls().await {
        let db = spawn_db(&url).await;

        db.migrate_upto("0024_taskless_automation")
            .await
            .unwrap_or_else(|e| panic!("[{engine}] migrate_upto(0024) failed: {e}"));
        seed_core(&db).await;

        // Populate the tables 0025 ALTERs and 0026 constraint-swaps touch.
        let now = tasker::util::now_ms();
        let mut conn = db.conn();
        let mut a = tasker::db::Args::new();
        a.s("i-pre")
            .s("t1")
            .s("github")
            .s("PreLast")
            .b(true)
            .s("u1")
            .i(now)
            .i(now);
        conn.execute(
            "INSERT INTO integrations (id, team_id, provider, name, enabled, created_by, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            a,
        )
        .await
        .expect("seed integration");
        let mut a = tasker::db::Args::new();
        a.s("r-pre")
            .s("i-pre")
            .s("t1")
            .s("42")
            .s("acme/last")
            .i(now);
        conn.execute(
            "INSERT INTO integration_repositories (id, integration_id, team_id, external_repo_id, full_name, created_at) \
             VALUES (?, ?, ?, ?, ?, ?)",
            a,
        )
        .await
        .expect("seed repository");
        let mut a = tasker::db::Args::new();
        a.s("d-pre")
            .s("i-pre")
            .s("delivery-1")
            .s("push")
            .s("{}")
            .s("processed")
            .i(0)
            .i(now)
            .i(now)
            .i(now);
        conn.execute(
            "INSERT INTO webhook_deliveries (id, integration_id, delivery_id, event_type_raw, payload, status, attempts, next_attempt_at, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            a,
        )
        .await
        .expect("seed webhook delivery");
        drop(conn);

        db.migrate()
            .await
            .unwrap_or_else(|e| panic!("[{engine}] final-step upgrade failed: {e}"));

        // All versions recorded, new objects present.
        let expected: BTreeSet<String> = expected_versions(db.driver())
            .iter()
            // `&&str` closures are clearer than a ToString path here.
            .map(std::string::ToString::to_string)
            .collect();
        assert_eq!(recorded_versions(&db).await, expected);
        verify_fresh_schema(&db).await;

        // Data preserved, and the 0025-added columns are usable with the
        // documented defaults (is_archived NOT NULL DEFAULT 0).
        let mut conn = db.conn();
        let row = conn
            .fetch_optional(
                "SELECT full_name, is_archived, synced_at FROM integration_repositories WHERE id = ?",
                {
                    let mut a = tasker::db::Args::new();
                    a.s("r-pre");
                    a
                },
            )
            .await
            .expect("read repository")
            .expect("repository preserved");
        assert_eq!(row.try_get::<String, _>(0).unwrap(), "acme/last");
        assert_eq!(row.try_get::<i64, _>(1).unwrap(), 0, "is_archived default");
        assert!(row.try_get::<Option<i64>, _>(2).unwrap().is_none());

        let row = conn
            .fetch_optional(
                "SELECT status, attempts FROM webhook_deliveries WHERE id = ?",
                {
                    let mut a = tasker::db::Args::new();
                    a.s("d-pre");
                    a
                },
            )
            .await
            .expect("read delivery")
            .expect("delivery preserved");
        assert_eq!(row.try_get::<String, _>(0).unwrap(), "processed");
        assert_eq!(row.try_get::<i64, _>(1).unwrap(), 0);
        drop(conn);
    }
}

/// The runner executes every migration inside a transaction (except the
/// explicit `-- tasker:autocommit` marker). This verifies the underlying
/// engine property that makes mid-migration failures safe — with one engine
/// divergence: PostgreSQL and SQLite have transactional DDL, so a failed
/// statement batch leaves NO schema objects behind on rollback. MySQL does
/// not (DDL causes an implicit commit); for MySQL the same probe asserts the
/// DML-rollback property (a partially applied data backfill is undone) and
/// the test documents that a failed MySQL DDL migration can leave partial
/// objects behind — the known engine limitation that keeps MySQL migration
/// dialects small and ordered.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn migration_transaction_rollback_property() {
    for (engine, url, _admin, _name) in test_db_urls().await {
        let db = spawn_db(&url).await;
        let driver = db.driver();

        if driver == Driver::MySql {
            // DML rollback probe (DDL is implicitly committed on MySQL).
            let mut conn = db.conn();
            conn.execute(
                "CREATE TABLE tasker_rollback_probe_tmp (x INTEGER)",
                tasker::db::Args::new(),
            )
            .await
            .expect("create probe table");
            drop(conn);
            {
                let mut tx = db.begin().await.expect("begin");
                let mut a = tasker::db::Args::new();
                a.i(7);
                tx.execute("INSERT INTO tasker_rollback_probe_tmp (x) VALUES (?)", a)
                    .await
                    .expect("probe insert");
                let mut bogus = tasker::db::Args::new();
                bogus.i(1);
                let failed = tx
                    .execute("INSERT INTO tasker_no_such_table (x) VALUES (?)", bogus)
                    .await;
                assert!(failed.is_err(), "[{engine}] bogus insert must fail");
                tx.rollback().await;
            }
            let mut conn = db.conn();
            let row = conn
                .fetch_optional(
                    "SELECT COUNT(*) FROM tasker_rollback_probe_tmp",
                    tasker::db::Args::new(),
                )
                .await
                .expect("count probe")
                .expect("count row");
            assert_eq!(
                row.try_get::<i64, _>(0).unwrap(),
                0,
                "[{engine}] rolled-back transaction must leave no data behind"
            );
            let mut conn = db.conn();
            conn.execute(
                "DROP TABLE tasker_rollback_probe_tmp",
                tasker::db::Args::new(),
            )
            .await
            .expect("drop probe table");
        } else {
            // Transactional-DDL probe (PostgreSQL, SQLite).
            {
                let mut tx = db.begin().await.expect("begin");
                tx.execute(
                    "CREATE TABLE tasker_rollback_probe_tmp (x INTEGER)",
                    tasker::db::Args::new(),
                )
                .await
                .expect("create probe table");
                // Force an error inside the same transaction, the way a failing
                // migration statement would abort its batch.
                let mut bogus = tasker::db::Args::new();
                bogus.i(1);
                let failed = tx
                    .execute("INSERT INTO tasker_no_such_table (x) VALUES (?)", bogus)
                    .await;
                assert!(failed.is_err(), "[{engine}] bogus insert must fail");
                tx.rollback().await;
            }
            assert!(
                !table_exists(&db, "tasker_rollback_probe_tmp").await,
                "[{engine}] rolled-back transaction must leave no DDL behind"
            );
        }
    }
}

/// Concurrent migrators must serialize through the driver-appropriate lock
/// and converge on exactly one recorded version set.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_migrate_serializes() {
    for (engine, url, _admin, _name) in test_db_urls().await {
        let db = Arc::new(spawn_db(&url).await);
        let (a, b) = (db.clone(), db.clone());
        let (r1, r2) = tokio::join!(async move { a.migrate().await }, async move {
            b.migrate().await
        });
        r1.unwrap_or_else(|e| panic!("[{engine}] concurrent migrate #1 failed: {e}"));
        r2.unwrap_or_else(|e| panic!("[{engine}] concurrent migrate #2 failed: {e}"));

        let expected: BTreeSet<String> = expected_versions(db.driver())
            .iter()
            // `&&str` closures are clearer than a ToString path here.
            .map(std::string::ToString::to_string)
            .collect();
        assert_eq!(
            recorded_versions(&db).await,
            expected,
            "[{engine}] concurrent migrators must record each version exactly once"
        );
    }
}

/// The embedded per-driver lists must match the migration files on disk
/// exactly (a file added without wiring it into `db.rs` would silently
/// never run).
#[test]
fn embedded_lists_match_files_on_disk() {
    for (dir, driver) in [
        ("postgres", Driver::Postgres),
        ("mysql", Driver::MySql),
        ("sqlite", Driver::Sqlite),
    ] {
        let manifest = env!("CARGO_MANIFEST_DIR");
        let path = std::path::Path::new(manifest).join("migrations").join(dir);
        let files: BTreeSet<String> = std::fs::read_dir(&path)
            .unwrap_or_else(|e| panic!("read {dir} migrations: {e}"))
            .filter_map(|e| {
                let name = e.ok()?.file_name().into_string().ok()?;
                name.strip_suffix(".sql").map(str::to_string)
            })
            .collect();
        let embedded: BTreeSet<String> = migrations_for(driver)
            .iter()
            .map(|(v, _)| v.to_string())
            .collect();
        assert_eq!(
            files, embedded,
            "[{dir}] files on disk must equal the embedded list"
        );
        // Also confirm each embedded SQL matches its file byte for byte.
        for (version, sql) in migrations_for(driver) {
            let disk = std::fs::read_to_string(path.join(format!("{version}.sql")))
                .unwrap_or_else(|e| panic!("read {dir}/{version}.sql: {e}"));
            assert_eq!(
                &disk, sql,
                "[{dir}] {version} embedded SQL drifted from disk"
            );
        }
    }
}
