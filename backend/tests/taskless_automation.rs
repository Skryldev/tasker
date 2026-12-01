//! Taskless automation end-to-end tests (Phase 8B, Task 5): integration
//! events evaluate through the shared Rules Engine — matched rules persist
//! executions and action intents with `task_id NULL` in the webhook
//! worker's processing transaction, and the Rules dispatcher executes them
//! with action compatibility decided at execution time (explicit-recipient
//! notifications run tasklessly; task-scoped actions dead-letter
//! permanently with a diagnosable category).

#![allow(
    clippy::similar_names,
    clippy::format_collect,
    clippy::struct_field_names,
    clippy::items_after_statements
)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::Row;
use tower::ServiceExt;
use uuid::Uuid;

use tasker::config::{Config, Environment, PoolConfig, WebhookWorkerConfig};
use tasker::db::Database;
use tasker::http::build_router;
use tasker::http::metrics::Metrics;
use tasker::integrations::Provider;
use tasker::integrations::credentials;
use tasker::integrations::store;
use tasker::integrations::webhook::worker;
use tasker::integrations::webhook::{
    NormalizedOutcome, ProviderAdapter, ProviderRegistry, RawWebhook, VerificationError,
    VerifiedDelivery,
};
use tasker::rules::events::IntegrationTriggerType;
use tasker::security::token;
use tasker::state::AppState;

#[path = "common_db.rs"]
mod common_db;

const SECRET: &str = "whsec-taskless-1";
const TEST_KEY: &[u8] = &[19u8; 32];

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
        webhook_worker: WebhookWorkerConfig {
            enabled: false, // tests drive run_once directly
            ..WebhookWorkerConfig::default()
        },
        integrations_key: Some(TEST_KEY.to_vec()),
        attachments: tasker::config::AttachmentsConfig {
            mode: tasker::config::AttachmentsMode::Disabled,
            local_dir: String::new(),
            max_bytes: 1,
            max_per_task: 0,
            s3_endpoint: None,
            s3_bucket: None,
            s3_access_key: None,
            s3_secret_key: None,
            s3_region: "us-east-1".into(),
        },
    }
}

struct TestApp {
    app: axum::Router,
    db: Arc<Database>,
}

async fn spawn_app(url: &str, registry: ProviderRegistry) -> TestApp {
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::WARN)
        .with_test_writer()
        .try_init();
    let config = test_config(url.to_string());
    let db = Database::connect(&config).await.expect("connect");
    db.migrate()
        .await
        .unwrap_or_else(|e| panic!("migrate failed: {e}"));
    let db = Arc::new(db);
    let state = AppState::with_registry((*db).clone(), config, registry);
    TestApp {
        app: build_router(state),
        db,
    }
}

/// The same HMAC adapter scheme as webhooks.rs: HMAC-SHA256 over the raw
/// body via the provider-neutral contract, mapped onto the push trigger.
struct PushAdapter;

impl ProviderAdapter for PushAdapter {
    fn provider(&self) -> Provider {
        Provider::GitHub
    }

    fn verify(
        &self,
        raw: &RawWebhook<'_>,
        secret: &str,
    ) -> Result<VerifiedDelivery, VerificationError> {
        let sig = raw
            .headers
            .get("x-test-signature")
            .and_then(|v| v.to_str().ok())
            .ok_or(VerificationError::MissingSignature)?;
        let hex = sig
            .strip_prefix("sha256=")
            .ok_or(VerificationError::MalformedSignature)?;
        if hex.len() != 64 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(VerificationError::MalformedSignature);
        }
        let mut mac =
            Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("hmac accepts any key length");
        mac.update(raw.body);
        let tag = mac.finalize().into_bytes();
        let expected_hex: String = tag.iter().map(|b| format!("{b:02x}")).collect();
        if !token::hashes_equal(&hex.to_ascii_lowercase(), &expected_hex) {
            return Err(VerificationError::InvalidSignature);
        }
        let delivery_id = raw
            .headers
            .get("x-test-delivery")
            .and_then(|v| v.to_str().ok())
            .ok_or(VerificationError::InvalidRequest("missing delivery header"))?;
        let event_type_raw = raw
            .headers
            .get("x-test-event")
            .and_then(|v| v.to_str().ok())
            .ok_or(VerificationError::InvalidRequest("missing event header"))?;
        Ok(VerifiedDelivery {
            delivery_id: delivery_id.to_string(),
            event_type_raw: event_type_raw.to_string(),
        })
    }

    fn normalize(&self, event_type_raw: &str, payload: &str) -> NormalizedOutcome {
        match event_type_raw {
            "push" => {
                let parsed: Value = serde_json::from_str(payload)
                    .map_err(|_| ())
                    .map_err(|()| NormalizedOutcome::Invalid {
                        reason: "payload is not valid JSON",
                    })
                    .unwrap_or(Value::Null);
                let branch = parsed
                    .get("branch")
                    .and_then(Value::as_str)
                    .unwrap_or("main")
                    .to_string();
                NormalizedOutcome::Event {
                    event_type: IntegrationTriggerType::GitPush,
                    occurred_at: 0,
                    state: json!({
                        "provider": "github",
                        "event_type": "git_push",
                        "branch": branch,
                        "repository": "octocat/tasker",
                        "actor": "octocat",
                        "commit_count": 1,
                    }),
                }
            }
            _ => NormalizedOutcome::Unsupported {
                reason: "unmapped test event",
            },
        }
    }
}

fn registry() -> ProviderRegistry {
    let mut map = std::collections::HashMap::new();
    map.insert(
        Provider::GitHub,
        Arc::new(PushAdapter) as Arc<dyn ProviderAdapter>,
    );
    ProviderRegistry::new(map)
}

async fn to_response(response: axum::response::Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 1_048_576)
        .await
        .unwrap_or_default();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

async fn seed_user(db: &Database, email: &str, display: &str) -> String {
    let mut conn = db.begin().await.unwrap();
    let hash = tasker::security::password::hash("test-password-123").unwrap();
    let user = tasker::users::insert(
        &mut conn,
        &tasker::users::NewUser {
            email,
            display_name: display,
            password_hash: &hash,
            username: None,
            instance_role: tasker::users::INSTANCE_ROLE_MEMBER,
        },
    )
    .await
    .unwrap_or_else(|e| panic!("seed_user {email} failed: {e}"));
    conn.commit().await.unwrap();
    user.id
}

struct Fixture {
    integration_id: String,
    team_id: String,
    admin_id: String,
}

async fn seed_fixture(app: &TestApp, suffix: &str) -> Fixture {
    let admin_email = format!("tl-{suffix}@test.local");
    let admin_id = seed_user(&app.db, &admin_email, "Taskless Admin").await;
    let session = login_as(&app.app, &admin_email, "test-password-123").await;
    let response = app
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/teams")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::COOKIE, &session)
                .body(Body::from(json!({"name": "TL"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let (code, team) = to_response(response).await;
    assert_eq!(code, StatusCode::CREATED);
    let team_id = team["id"].as_str().unwrap().to_string();
    let integration_id = {
        let mut conn = app.db.conn();
        store::create_integration(
            &mut conn,
            &team_id,
            &format!("tl-{suffix}"),
            None,
            Provider::GitHub,
            &admin_id,
        )
        .await
        .expect("create integration")
    };
    {
        let mut conn = app.db.conn();
        credentials::provision_credential(
            &mut conn,
            &integration_id,
            SECRET,
            TEST_KEY,
            &admin_id,
            tasker::util::now_ms(),
        )
        .await
        .expect("provision credential");
        store::set_integration_enabled(&mut conn, &integration_id, true, tasker::util::now_ms())
            .await
            .expect("enable integration");
    }
    Fixture {
        integration_id,
        team_id,
        admin_id,
    }
}

async fn login_as(app: &axum::Router, email: &str, password: &str) -> String {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": email, "password": password }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        response.status(),
        StatusCode::OK,
        "login failed for {email}"
    );
    response.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

/// Seed one enabled rule row + immutable version directly (the rules
/// management API is Task 6; Task 5 proves the evaluation pipeline).
async fn seed_integration_rule(
    app: &TestApp,
    team_id: &str,
    created_by: &str,
    name: &str,
    condition_json: &str,
    actions_json: &str,
) -> String {
    let rule_id = Uuid::now_v7().to_string();
    let mut conn = app.db.conn();
    let now = tasker::util::now_ms();
    let mut args = tasker::db::Args::new();
    args.s(&rule_id)
        .s(team_id)
        .s(name)
        .opt_s(None::<String>) // description
        .s("git_push")
        .b(true)
        .i(1i64)
        .s(condition_json)
        .s(actions_json)
        .s(created_by)
        .i(now)
        .i(now)
        .opt_i(None::<i64>); // archived_at
    conn.execute(
        "INSERT INTO rules (id, team_id, name, description, trigger_type, enabled, \
         current_version, condition_json, actions_json, created_by, created_at, updated_at, \
         archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        args,
    )
    .await
    .unwrap_or_else(|e| panic!("rule insert: {e}"));
    let mut args = tasker::db::Args::new();
    args.s(&rule_id)
        .i(1i64)
        .s("git_push")
        .s(condition_json)
        .s(actions_json)
        .s(created_by)
        .i(now);
    conn.execute(
        "INSERT INTO rule_versions (rule_id, version, trigger_type, condition_json, \
         actions_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        args,
    )
    .await
    .unwrap_or_else(|e| panic!("rule version insert: {e}"));
    rule_id
}

async fn fetch_delivery_status(
    db: &Database,
    integration_id: &str,
    delivery_id: &str,
) -> Option<(String, String)> {
    let mut conn = db.conn();
    let mut args = tasker::db::Args::new();
    args.s(integration_id).s(delivery_id);
    conn.fetch_optional(
        "SELECT id, status FROM webhook_deliveries \
         WHERE integration_id = ? AND delivery_id = ?",
        args,
    )
    .await
    .expect("fetch delivery")
    .map(|r| {
        (
            r.try_get::<String, _>("id").unwrap(),
            r.try_get::<String, _>("status").unwrap(),
        )
    })
}

/// Row count for one portable SQL statement (dry-run isolation evidence).
async fn db_fetch_count(conn: &mut tasker::db::Conn<'_>, sql: &str) -> i64 {
    conn.fetch_optional(sql, tasker::db::Args::new())
        .await
        .unwrap()
        .map_or(0i64, |r| r.try_get::<i64, _>("n").unwrap())
}

#[tokio::test]
async fn taskless_automation_matrix() {
    for (engine, url, _admin_url, _db_name) in common_db::test_db_urls().await {
        let app = spawn_app(&url, registry()).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;
        let registry = registry();
        let metrics = Metrics::new();
        let config = WebhookWorkerConfig::default();
        let semaphore = Arc::new(tokio::sync::Semaphore::new(1)); // single-writer engine

        // Two rules on git_push: one taskless-compatible (explicit-recipient
        // notification), one task-scoped (add_comment — must dead-letter).
        let notify_rule = seed_integration_rule(
            &app,
            &fx.team_id,
            &fx.admin_id,
            &format!("notify-{suffix}"),
            r#"{"field":"integration.branch","op":"EQ","value":"feature/login"}"#,
            &json!([
                {"recipients": {"selectors": [], "users": [fx.admin_id.clone()]}}
            ])
            .to_string(),
        )
        .await;
        let comment_rule = seed_integration_rule(
            &app,
            &fx.team_id,
            &fx.admin_id,
            &format!("comment-{suffix}"),
            r#"{"field":"integration.provider","op":"EQ","value":"github"}"#,
            &json!([
                {"body": "does not belong anywhere"}
            ])
            .to_string(),
        )
        .await;

        // GitHub push to the matching branch, through the real pipeline.
        let push = json!({
            "branch": "feature/login",
            "commits": 1,
        })
        .to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
        mac.update(push.as_bytes());
        let tag = mac.finalize().into_bytes();
        let sig = format!(
            "sha256={}",
            tag.iter().map(|b| format!("{b:02x}")).collect::<String>()
        );
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/webhooks/github/{}", fx.integration_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header("x-test-signature", &sig)
                        .header("x-test-delivery", "taskless-1")
                        .header("x-test-event", "push")
                        .body(Body::from(push.into_bytes()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::ACCEPTED, "[{engine}] push accepted");

        // Drain to terminal: event + evaluations + completion commit atomically.
        for _ in 0..60 {
            let claimed = worker::run_once(&app.db, &registry, &config, "w", &metrics, &semaphore)
                .await
                .unwrap_or(0);
            if claimed == 0 {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                if fetch_delivery_status(&app.db, &fx.integration_id, "taskless-1")
                    .await
                    .is_some_and(|(_, status)| status == "processed")
                {
                    break;
                }
            }
        }
        let (delivery_row_id, status) =
            fetch_delivery_status(&app.db, &fx.integration_id, "taskless-1")
                .await
                .unwrap();
        assert_eq!(status, "processed", "[{engine}]");

        // The event evaluated: execution + intent with task_id NULL.
        let mut conn = app.db.conn();
        let mut args = tasker::db::Args::new();
        args.s(&notify_rule).s(&delivery_row_id);
        let execution = conn
            .fetch_optional(
                "SELECT e.task_id AS exec_task, o.task_id AS outbox_task, \
                        o.status AS outbox_status \
                 FROM rule_executions e \
                 LEFT JOIN automation_outbox o ON o.execution_id = e.id \
                 WHERE e.rule_id = ? AND e.event_id = \
                 (SELECT id FROM domain_events WHERE source_delivery_id = ?)",
                args,
            )
            .await
            .unwrap();
        let exec = execution.expect("[{engine}] notify rule evaluated");
        assert!(
            exec.try_get::<Option<String>, _>("exec_task")
                .unwrap()
                .is_none(),
            "[{engine}] integration executions are taskless"
        );
        assert!(
            exec.try_get::<Option<String>, _>("outbox_task")
                .unwrap()
                .is_none(),
            "[{engine}] taskless intent"
        );
        assert_eq!(
            exec.try_get::<String, _>("outbox_status").unwrap(),
            "pending",
            "[{engine}] intent queued"
        );

        // The task-scoped rule also evaluated (its intent will dead-letter).
        let mut args = tasker::db::Args::new();
        args.s(&comment_rule).s(&delivery_row_id);
        let comment_exec = conn
            .fetch_optional(
                "SELECT e.id FROM rule_executions e \
                 WHERE e.rule_id = ? AND e.event_id = \
                 (SELECT id FROM domain_events WHERE source_delivery_id = ?)",
                args,
            )
            .await
            .unwrap();
        assert!(comment_exec.is_some(), "[{engine}] comment rule evaluated");
        drop(conn);

        // ---- Rules dispatcher executes the taskless intents ----
        let rules_config = tasker::config::RulesWorkerConfig {
            batch_size: 16,
            max_concurrent: 1, // single-writer engine
            ..tasker::config::RulesWorkerConfig::default()
        };
        let rules_metrics = Metrics::new();
        let rules_semaphore = Arc::new(tokio::sync::Semaphore::new(1));
        for _ in 0..10 {
            let claimed = tasker::rules::dispatcher::run_once(
                &app.db,
                &rules_config,
                "rules-w",
                &rules_metrics,
                &rules_semaphore,
            )
            .await
            .unwrap_or(0);
            if claimed == 0 {
                let pending = {
                    let mut conn = app.db.conn();
                    conn.fetch_optional(
                        "SELECT COUNT(*) AS n FROM automation_outbox \
                         WHERE status IN ('pending', 'processing', 'retryable_failed')",
                        tasker::db::Args::new(),
                    )
                    .await
                    .unwrap()
                    .map_or(0i64, |r| r.try_get::<i64, _>("n").unwrap())
                };
                if pending == 0 {
                    break;
                }
            }
        }

        // The notification executed tasklessly: task_id NULL, recipient got it.
        let mut conn = app.db.conn();
        let mut args = tasker::db::Args::new();
        args.s(&fx.admin_id);
        let notified = conn
            .fetch_optional(
                "SELECT COUNT(*) AS n FROM notifications \
                 WHERE recipient_id = ? AND event = 'automation_triggered' AND task_id IS NULL",
                args,
            )
            .await
            .unwrap()
            .map_or(0i64, |r| r.try_get::<i64, _>("n").unwrap());
        assert!(notified >= 1, "[{engine}] taskless notification recorded");
        drop(conn);
        let mut conn = app.db.conn();
        let mut args = tasker::db::Args::new();
        args.s(&comment_rule);
        let dead = conn
            .fetch_optional(
                "SELECT o.last_error_category, o.last_error_detail \
                 FROM automation_outbox o \
                 JOIN rule_executions e ON e.id = o.execution_id \
                 WHERE e.rule_id = ? AND o.status = 'dead_letter'",
                args,
            )
            .await
            .unwrap()
            .expect("[{engine}] dead-lettered intent recorded");
        assert_eq!(
            dead.try_get::<String, _>("last_error_category").unwrap(),
            "permanent",
            "[{engine}]"
        );
        let detail = dead.try_get::<String, _>("last_error_detail").unwrap();
        assert!(
            detail.contains("requires a task context"),
            "[{engine}] diagnosable: {detail}"
        );
        drop(dead);

        // Replay protection: one execution per (rule, event) — the delivery
        // is terminal, so no re-evaluation can happen.
        let mut args = tasker::db::Args::new();
        args.s(&notify_rule);
        let executions = conn
            .fetch_optional(
                "SELECT COUNT(*) AS n FROM rule_executions WHERE rule_id = ?",
                args,
            )
            .await
            .unwrap()
            .map_or(0i64, |r| r.try_get::<i64, _>("n").unwrap());
        assert_eq!(executions, 1, "[{engine}] one execution per (rule, event)");
    }
}

/// Integration rule authoring through the management API (Phase 8B, Task 6
/// completion): git triggers are accepted, conditions are namespace-locked,
/// taskless-incompatible actions are rejected up front, CAS updates work,
/// and an authored rule runs through the real webhook → evaluation loop
/// with the execution visible in the history endpoint.
#[tokio::test]
async fn integration_rules_authoring_matrix() {
    for (engine, url, _admin_url, _db_name) in common_db::test_db_urls().await {
        let app = spawn_app(&url, registry()).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;
        let session = login_as(
            &app.app,
            &format!("tl-{suffix}@test.local"),
            "test-password-123",
        )
        .await;

        let notify_actions = json!([
            {"recipients": {"selectors": [], "users": [fx.admin_id.clone()]}}
        ]);

        // ---- Happy path: git trigger, integration condition, taskless action.
        let (code, rule) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/teams/{}/rules", fx.team_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &session)
                        .body(Body::from(
                            json!({
                                "name": format!("push-watcher-{suffix}"),
                                "trigger_type": "git_push",
                                "condition": {
                                    "field": "integration.branch",
                                    "op": "EQ",
                                    "value": "main",
                                },
                                "actions": notify_actions,
                                "enabled": true,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::CREATED,
            "[{engine}] integration rule created: {rule}"
        );
        assert_eq!(rule["trigger_type"].as_str(), Some("git_push"));
        assert_eq!(rule["current_version"].as_i64(), Some(1));
        assert_eq!(rule["enabled"].as_bool(), Some(true));
        let rule_id = rule["id"].as_str().unwrap().to_string();

        // ---- Task-scoped actions are rejected up front (authoring gate);
        //      a rule that can only dead-letter is never stored.
        for (label, actions) in [
            ("add_comment", json!([{"body": "nope"}])),
            (
                "selector recipients",
                json!([{"recipients": {"selectors": ["assignee"], "users": []}}]),
            ),
        ] {
            let (code, err) = to_response(
                app.app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/v1/teams/{}/rules", fx.team_id))
                            .header(header::CONTENT_TYPE, "application/json")
                            .header(header::COOKIE, &session)
                            .body(Body::from(
                                json!({
                                    "name": format!("bad-{label}-{suffix}"),
                                    "trigger_type": "git_push",
                                    "condition": {
                                        "field": "integration.branch",
                                        "op": "EQ",
                                        "value": "main",
                                    },
                                    "actions": actions,
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
            )
            .await;
            assert_eq!(
                code,
                StatusCode::UNPROCESSABLE_ENTITY,
                "[{engine}] {label} rejected"
            );
            let detail = err["errors"][0]["message"].as_str().unwrap_or_default();
            assert!(
                detail.contains("task"),
                "[{engine}] {label}: actionable message, got: {detail}"
            );
        }

        // ---- Namespace locking, both directions.
        let (code, err) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/teams/{}/rules", fx.team_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &session)
                        .body(Body::from(
                            json!({
                                "name": format!("mixed-int-{suffix}"),
                                "trigger_type": "git_push",
                                "condition": {
                                    "field": "task.status",
                                    "op": "EQ",
                                    "value": "in_progress",
                                },
                                "actions": notify_actions,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] task field on git rule"
        );
        assert!(
            err["errors"][0]["message"]
                .as_str()
                .unwrap_or_default()
                .contains("namespace"),
            "[{engine}] namespace error: {err}"
        );

        let (code, err) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/teams/{}/rules", fx.team_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &session)
                        .body(Body::from(
                            json!({
                                "name": format!("mixed-task-{suffix}"),
                                "trigger_type": "task_status_changed",
                                "condition": {
                                    "field": "integration.branch",
                                    "op": "EQ",
                                    "value": "main",
                                },
                                "actions": json!([
                                    {"recipients": {"selectors": ["assignee"], "users": []}}
                                ]),
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] integration field on task rule"
        );
        assert!(
            err["errors"][0]["message"]
                .as_str()
                .unwrap_or_default()
                .contains("namespace"),
            "[{engine}] namespace error: {err}"
        );

        // ---- Unknown trigger stays 422.
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/teams/{}/rules", fx.team_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &session)
                        .body(Body::from(
                            json!({
                                "name": format!("unknown-trigger-{suffix}"),
                                "trigger_type": "git_merged",
                                "condition": {
                                    "field": "integration.branch",
                                    "op": "EQ",
                                    "value": "main",
                                },
                                "actions": notify_actions,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] unknown trigger"
        );

        // ---- CAS update bumps the version; a stale expected_version 409s.
        let patch = |expected: i64, condition: Value| {
            let app = app.app.clone();
            let session = session.clone();
            let rid = rule_id.clone();
            async move {
                to_response(
                    app.oneshot(
                        Request::builder()
                            .method("PATCH")
                            .uri(format!("/api/v1/rules/{rid}"))
                            .header(header::CONTENT_TYPE, "application/json")
                            .header(header::COOKIE, &session)
                            .body(Body::from(
                                json!({
                                    "expected_version": expected,
                                    "condition": condition,
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
                )
                .await
            }
        };
        let (code, updated) = patch(
            1,
            json!({"field": "integration.branch", "op": "EQ", "value": "feature/login"}),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] CAS update: {updated}");
        assert_eq!(updated["current_version"].as_i64(), Some(2));
        let (code, conflict) = patch(
            1,
            json!({"field": "integration.branch", "op": "EQ", "value": "lost-race"}),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::CONFLICT,
            "[{engine}] stale CAS: {conflict}"
        );

        // ---- List filter accepts the git vocabulary.
        let (code, page) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri(format!(
                            "/api/v1/teams/{}/rules?trigger_type=git_push",
                            fx.team_id
                        ))
                        .header(header::COOKIE, &session)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(page["total"].as_i64(), Some(1), "[{engine}] filtered list");
        assert_eq!(page["items"][0]["id"].as_str(), Some(rule_id.as_str()));

        // ---- End-to-end: authored rule runs on a real signed delivery.
        let push = json!({"branch": "feature/login", "commits": 3}).to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
        mac.update(push.as_bytes());
        let tag = mac.finalize().into_bytes();
        let sig = format!(
            "sha256={}",
            tag.iter().map(|b| format!("{b:02x}")).collect::<String>()
        );
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/webhooks/github/{}", fx.integration_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header("x-test-signature", &sig)
                        .header("x-test-delivery", "authoring-1")
                        .header("x-test-event", "push")
                        .body(Body::from(push.into_bytes()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::ACCEPTED, "[{engine}] push accepted");

        let webhook_registry = registry();
        let metrics = Metrics::new();
        let webhook_config = WebhookWorkerConfig::default();
        let webhook_semaphore = Arc::new(tokio::sync::Semaphore::new(1));
        for _ in 0..60 {
            let claimed = worker::run_once(
                &app.db,
                &webhook_registry,
                &webhook_config,
                "w-authoring",
                &metrics,
                &webhook_semaphore,
            )
            .await
            .unwrap_or(0);
            if claimed == 0
                && fetch_delivery_status(&app.db, &fx.integration_id, "authoring-1")
                    .await
                    .is_some_and(|(_, status)| status == "processed")
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(
            fetch_delivery_status(&app.db, &fx.integration_id, "authoring-1")
                .await
                .unwrap()
                .1,
            "processed",
            "[{engine}] delivery terminal"
        );

        // ---- Rules dispatcher executes the authored taskless intent; the
        //      ledger row (visible in history) appears with the delivery.
        let rules_config = tasker::config::RulesWorkerConfig {
            batch_size: 16,
            max_concurrent: 1, // single-writer engine
            ..tasker::config::RulesWorkerConfig::default()
        };
        let rules_metrics = Metrics::new();
        let rules_semaphore = Arc::new(tokio::sync::Semaphore::new(1));
        for _ in 0..10 {
            let claimed = tasker::rules::dispatcher::run_once(
                &app.db,
                &rules_config,
                "rules-authoring",
                &rules_metrics,
                &rules_semaphore,
            )
            .await
            .unwrap_or(0);
            if claimed == 0 {
                break;
            }
        }

        // ---- History endpoint shows the integration execution with full
        //      provenance: origin integration, git event type, matched, and
        //      the exact executed version (2 — the CAS-updated definition).
        let (code, history) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri(format!("/api/v1/rules/{rule_id}/history"))
                        .header(header::COOKIE, &session)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(
            history["total"].as_i64(),
            Some(1),
            "[{engine}] one execution: {history}"
        );
        let exec = &history["items"][0];
        assert_eq!(exec["event_type"].as_str(), Some("git_push"));
        assert_eq!(exec["event_origin"].as_str(), Some("integration"));
        assert_eq!(exec["condition_result"].as_str(), Some("matched"));
        assert_eq!(
            exec["rule_version"].as_i64(),
            Some(2),
            "[{engine}] executed version is the current one"
        );
        assert_eq!(
            exec["actions"][0]["action_type"].as_str(),
            Some("send_notification")
        );
        assert_eq!(
            exec["actions"][0]["outbox_status"].as_str(),
            Some("delivered"),
            "[{engine}] dispatched by the rules worker"
        );
    }
}

/// Automation operations dashboard matrix (Increment 18): team-scoped
/// overview aggregations from authoritative tables, the execution explorer
/// (filters, pagination, stable sort), execution detail with a
/// persisted-facts timeline, intent/DLQ inspection without payload
/// exposure, guarded Owner/Admin-only replay with audit, CAS convergence on
/// concurrent replays, and cross-team isolation (outsider 404).
#[tokio::test]
async fn automation_operations_matrix() {
    for (engine, url, _admin_url, _db_name) in common_db::test_db_urls().await {
        let app = spawn_app(&url, registry()).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;
        let owner_session = login_as(
            &app.app,
            &format!("tl-{suffix}@test.local"),
            "test-password-123",
        )
        .await;

        // Manager and member users for the authorization boundaries.
        let manager_email = format!("mgr-{suffix}@test.local");
        let member_email = format!("mbr-{suffix}@test.local");
        seed_user(&app.db, &manager_email, "Ops Manager").await;
        seed_user(&app.db, &member_email, "Ops Member").await;
        for (email, role) in [(&manager_email, "manager"), (&member_email, "member")] {
            let (code, _) = to_response(
                app.app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/v1/teams/{}/members", fx.team_id))
                            .header(header::CONTENT_TYPE, "application/json")
                            .header(header::COOKIE, &owner_session)
                            .body(Body::from(
                                json!({ "email": email, "role": role }).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
            )
            .await;
            assert_eq!(code, StatusCode::CREATED, "[{engine}] add {role}");
        }
        let manager_session = login_as(&app.app, &manager_email, "test-password-123").await;
        let member_session = login_as(&app.app, &member_email, "test-password-123").await;

        // A working rule (explicit-recipient notification) and a
        // dead-letter-bound rule (task-scoped add_comment), seeded directly.
        let notify_rule = seed_integration_rule(
            &app,
            &fx.team_id,
            &fx.admin_id,
            &format!("ops-notify-{suffix}"),
            r#"{"field":"integration.branch","op":"EQ","value":"feature/login"}"#,
            &json!([{ "recipients": { "selectors": [], "users": [fx.admin_id.clone()] } }])
                .to_string(),
        )
        .await;
        let comment_rule = seed_integration_rule(
            &app,
            &fx.team_id,
            &fx.admin_id,
            &format!("ops-comment-{suffix}"),
            r#"{"field":"integration.provider","op":"EQ","value":"github"}"#,
            &json!([{ "body": "dead-letter bound" }]).to_string(),
        )
        .await;

        // Real signed delivery evaluated by both rules.
        let push = json!({ "branch": "feature/login", "commits": 1 }).to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
        mac.update(push.as_bytes());
        let tag = mac.finalize().into_bytes();
        let sig = format!(
            "sha256={}",
            tag.iter().map(|b| format!("{b:02x}")).collect::<String>()
        );
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/webhooks/github/{}", fx.integration_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header("x-test-signature", &sig)
                        .header("x-test-delivery", "ops-1")
                        .header("x-test-event", "push")
                        .body(Body::from(push.into_bytes()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::ACCEPTED, "[{engine}] push accepted");

        // Drain both workers to terminal states.
        let webhook_registry = registry();
        let metrics = Metrics::new();
        let webhook_config = WebhookWorkerConfig::default();
        let webhook_semaphore = Arc::new(tokio::sync::Semaphore::new(1));
        for _ in 0..60 {
            let claimed = worker::run_once(
                &app.db,
                &webhook_registry,
                &webhook_config,
                "w-ops",
                &metrics,
                &webhook_semaphore,
            )
            .await
            .unwrap_or(0);
            if claimed == 0
                && fetch_delivery_status(&app.db, &fx.integration_id, "ops-1")
                    .await
                    .is_some_and(|(_, status)| status == "processed")
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let rules_config = tasker::config::RulesWorkerConfig {
            batch_size: 16,
            max_concurrent: 1,
            ..tasker::config::RulesWorkerConfig::default()
        };
        let rules_metrics = Metrics::new();
        let rules_semaphore = Arc::new(tokio::sync::Semaphore::new(1));
        for _ in 0..10 {
            let claimed = tasker::rules::dispatcher::run_once(
                &app.db,
                &rules_config,
                "rules-ops",
                &rules_metrics,
                &rules_semaphore,
            )
            .await
            .unwrap_or(0);
            if claimed == 0 {
                break;
            }
        }

        let get = |session: &str, path: String| {
            let app = app.app.clone();
            let session = session.to_string();
            async move {
                to_response(
                    app.oneshot(
                        Request::builder()
                            .method("GET")
                            .uri(format!("/api/v1{path}"))
                            .header(header::COOKIE, &session)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
                )
                .await
            }
        };

        // ---- Authorization boundaries.
        let (code, _) = get(
            &member_session,
            format!("/teams/{}/automation/overview", fx.team_id),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::FORBIDDEN,
            "[{engine}] member cannot read operations"
        );
        let (code, _) = get(
            &manager_session,
            format!("/teams/{}/automation/overview", fx.team_id),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] manager reads operations");

        // ---- Cross-team isolation: a second team's owner is an outsider.
        let _fx2 = seed_fixture(&app, &format!("{suffix}-b")).await;
        let owner2_session = login_as(
            &app.app,
            &format!("tl-{suffix}-b@test.local"),
            "test-password-123",
        )
        .await;
        let (code, _) = get(
            &owner2_session,
            format!("/teams/{}/automation/overview", fx.team_id),
        )
        .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "[{engine}] outsider 404");

        // ---- Overview aggregations reflect the real pipeline outcome.
        let (code, overview) = get(
            &owner_session,
            format!("/teams/{}/automation/overview", fx.team_id),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(
            overview["executions"]["total"].as_i64(),
            Some(2),
            "[{engine}] both rules evaluated: {overview}"
        );
        assert_eq!(overview["executions"]["matched"].as_i64(), Some(2));
        assert!(
            overview["intents"]["delivered"].as_i64().unwrap_or(0) >= 1,
            "[{engine}] delivered intent counted"
        );
        assert!(
            overview["intents"]["dead_letter"].as_i64().unwrap_or(0) >= 1,
            "[{engine}] dead-lettered intent counted"
        );
        assert!(
            overview["triggers"]["git_push"].as_i64().unwrap_or(0) == 2,
            "[{engine}] trigger distribution"
        );
        assert!(
            overview["actions"]["send_notification"]
                .as_i64()
                .unwrap_or(0)
                >= 1,
            "[{engine}] action distribution"
        );
        assert!(
            overview["series"].as_array().is_some_and(|s| !s.is_empty()),
            "[{engine}] daily series covers today"
        );

        // ---- Execution explorer: filters and pagination.
        let (code, page) = get(
            &owner_session,
            format!(
                "/teams/{}/automation/executions?trigger_type=git_push&page_size=1",
                fx.team_id
            ),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(page["total"].as_i64(), Some(2));
        assert_eq!(page["items"].as_array().map(Vec::len), Some(1));
        let rule_name = page["items"][0]["rule_name"].as_str().unwrap().to_string();
        assert!(
            rule_name.contains("ops-")
                && (rule_name.contains("notify") || rule_name.contains("comment")),
            "[{engine}] rule name joined for the explorer"
        );

        let (code, filtered) = get(
            &owner_session,
            format!(
                "/teams/{}/automation/executions?rule_id={notify_rule}&status=completed",
                fx.team_id
            ),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(filtered["total"].as_i64(), Some(1));
        let exec_id = filtered["items"][0]["id"].as_str().unwrap().to_string();

        // Invalid filters are 422, not silent matches.
        let (code, _) = get(
            &owner_session,
            format!("/teams/{}/automation/executions?status=settled", fx.team_id),
        )
        .await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY);

        // ---- Execution detail: persisted-facts timeline + intents.
        let (code, detail) = get(
            &owner_session,
            format!("/teams/{}/automation/executions/{exec_id}", fx.team_id),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        let kinds: Vec<&str> = detail["timeline"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["kind"].as_str().unwrap())
            .collect();
        assert!(kinds.contains(&"event_recorded"), "[{engine}] {kinds:?}");
        assert!(kinds.contains(&"execution_created"), "[{engine}] {kinds:?}");
        assert!(kinds.contains(&"action_recorded"), "[{engine}] {kinds:?}");
        assert_eq!(detail["actions"][0]["outcome"].as_str(), Some("completed"));
        assert_eq!(detail["intents"][0]["status"].as_str(), Some("delivered"));
        // Payloads never cross the operations API.
        assert!(detail["intents"][0].get("payload").is_none());

        // ---- DLQ inspection + guarded replay.
        let (code, dlq) = get(
            &owner_session,
            format!("/teams/{}/automation/intents?dlq=true", fx.team_id),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(dlq["total"].as_i64(), Some(1), "[{engine}] DLQ: {dlq}");
        let intent_id = dlq["items"][0]["id"].as_str().unwrap().to_string();
        assert_eq!(
            dlq["items"][0]["rule_id"].as_str(),
            Some(comment_rule.as_str())
        );
        assert!(
            dlq["items"][0]["last_error_detail"]
                .as_str()
                .unwrap_or_default()
                .contains("task"),
            "[{engine}] sanitized diagnosis present"
        );

        let replay = |session: &str| {
            let app = app.app.clone();
            let session = session.to_string();
            let team = fx.team_id.clone();
            let intent = intent_id.clone();
            async move {
                to_response(
                    app.oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!(
                                "/api/v1/teams/{team}/automation/intents/{intent}/replay"
                            ))
                            .header(header::COOKIE, &session)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
                )
                .await
            }
        };

        let (code, _) = replay(&member_session).await;
        assert_eq!(
            code,
            StatusCode::FORBIDDEN,
            "[{engine}] member cannot replay"
        );
        let (code, replayed) = replay(&owner_session).await;
        assert_eq!(code, StatusCode::OK, "[{engine}] owner replays: {replayed}");
        assert_eq!(replayed["status"].as_str(), Some("pending"));
        assert_eq!(replayed["prior_attempts"].as_i64(), Some(1));
        let (code, conflict) = replay(&owner_session).await;
        assert_eq!(
            code,
            StatusCode::CONFLICT,
            "[{engine}] concurrent/double replay converges: {conflict}"
        );

        // Audit trail records the replay with the preserved failure history.
        let audited = {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.s(&fx.team_id).s("automation_intent_replayed");
            conn.fetch_optional(
                "SELECT id FROM activities WHERE team_id = ? AND event = ?",
                args,
            )
            .await
            .unwrap()
            .is_some()
        };
        assert!(audited, "[{engine}] replay audited");

        // The replayed intent is claimable again (the dispatcher converges
        // it to dead_letter once more — the effect is still task-scoped).
        for _ in 0..5 {
            let claimed = tasker::rules::dispatcher::run_once(
                &app.db,
                &rules_config,
                "rules-ops-2",
                &rules_metrics,
                &rules_semaphore,
            )
            .await
            .unwrap_or(0);
            if claimed == 0 {
                break;
            }
        }
        let (code, dlq_after) = get(
            &owner_session,
            format!("/teams/{}/automation/intents?dlq=true", fx.team_id),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(
            dlq_after["total"].as_i64(),
            Some(1),
            "[{engine}] replayed permanent failure dead-letters again"
        );
        let _ = notify_rule; // referenced in filters above
    }
}

/// Dry Run isolation matrix (Increment 19): the simulation pipeline reuses
/// the authoritative parser/evaluator but must leave zero production side
/// effects — no executions, no outbox intents, no notifications, no
/// comments, no rule-version bumps, no activity records. Evidence is
/// row-count deltas around every call, not just response inspection.
#[tokio::test]
async fn dry_run_isolation_matrix() {
    for (engine, url, _admin_url, _db_name) in common_db::test_db_urls().await {
        let app = spawn_app(&url, registry()).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;
        let owner_session = login_as(
            &app.app,
            &format!("tl-{suffix}@test.local"),
            "test-password-123",
        )
        .await;

        // A stored (enabled) rule with an immutable version to simulate.
        let (code, rule) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/teams/{}/rules", fx.team_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &owner_session)
                        .body(Body::from(
                            json!({
                                "name": format!("dry-{suffix}"),
                                "trigger_type": "git_push",
                                "condition": {
                                    "field": "integration.branch",
                                    "op": "EQ",
                                    "value": "main",
                                },
                                "actions": [
                                    {"recipients": {"selectors": [], "users": [fx.admin_id.clone()]}}
                                ],
                                "enabled": true,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED);
        let rule_id = rule["id"].as_str().unwrap().to_string();

        /// Snapshot every table a simulation could plausibly touch.
        async fn table_count(db: &std::sync::Arc<Database>, sql: &str) -> i64 {
            let mut conn = db.conn();
            db_fetch_count(&mut conn, sql).await
        }
        let db = app.db.clone();
        let snapshot = move || {
            let db = db.clone();
            async move {
                (
                    table_count(&db, "SELECT COUNT(*) AS n FROM rule_executions").await,
                    table_count(&db, "SELECT COUNT(*) AS n FROM automation_outbox").await,
                    table_count(&db, "SELECT COUNT(*) AS n FROM rule_action_results").await,
                    table_count(&db, "SELECT COUNT(*) AS n FROM notifications").await,
                    table_count(&db, "SELECT COUNT(*) AS n FROM comments").await,
                    table_count(&db, "SELECT COUNT(*) AS n FROM activities").await,
                    table_count(&db, "SELECT COUNT(*) AS n FROM domain_events").await,
                )
            }
        };
        let before = snapshot().await;

        let dry_run = |path: String, body: Value| {
            let app = app.app.clone();
            let session = owner_session.clone();
            async move {
                to_response(
                    app.oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/v1{path}"))
                            .header(header::CONTENT_TYPE, "application/json")
                            .header(header::COOKIE, &session)
                            .body(Body::from(body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
                )
                .await
            }
        };

        // ---- Draft validation-only: an INVALID definition returns 200 with
        //      valid=false (the API contract separates request-shape errors
        //      from rule-validation findings).
        let (code, result) = dry_run(
            format!("/teams/{}/rules/dry-run", fx.team_id),
            json!({
                "trigger_type": "task_status_changed",
                "condition": {"field": "task.status", "op": "LT", "value": "todo"},
                "actions": [{"body": "hi"}],
            }),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::OK,
            "[{engine}] validation findings are 200"
        );
        assert_eq!(result["valid"].as_bool(), Some(false));
        assert!(
            !result["errors"].as_array().unwrap().is_empty(),
            "[{engine}] structured errors: {result}"
        );

        // ---- Draft simulate: task trigger, nested conditions, matched.
        let (code, result) = dry_run(
            format!("/teams/{}/rules/dry-run", fx.team_id),
            json!({
                "trigger_type": "task_status_changed",
                "condition": {
                    "all": [
                        {"field": "task.priority", "op": "IN", "values": ["urgent", "critical"]},
                        {"not": {"field": "event.new_status", "op": "EQ", "value": "closed"}}
                    ]
                },
                "actions": [
                    {"body": "escalate"},
                    {"recipients": {"selectors": ["assignee"], "users": []}}
                ],
                "mode": "simulate",
                "sample": {"fields": {
                    "task.priority": "critical",
                    "event.previous_status": "todo",
                    "event.new_status": "in_progress",
                    "event.actor_id": "00000000-0000-0000-0000-00000000000a",
                }},
            }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] simulate draft: {result}");
        assert_eq!(result["valid"].as_bool(), Some(true));
        assert_eq!(result["matched"].as_bool(), Some(true));
        assert_eq!(result["executed"].as_bool(), Some(false));
        // Trace explains the tree: group + children with per-node results.
        assert_eq!(result["trace"]["kind"].as_str(), Some("all"));
        assert_eq!(result["trace"]["result"].as_bool(), Some(true));
        assert_eq!(
            result["trace"]["children"][0]["kind"].as_str(),
            Some("compare")
        );
        assert_eq!(result["trace"]["children"][1]["kind"].as_str(), Some("not"));
        // Planned actions preserve declaration order, never claim execution.
        let planned = result["planned_actions"].as_array().unwrap();
        assert_eq!(planned.len(), 2);
        assert_eq!(planned[0]["action_type"].as_str(), Some("add_comment"));
        assert_eq!(
            planned[1]["action_type"].as_str(),
            Some("send_notification")
        );
        // Omitted task.status produced an explicit default warning.
        assert!(
            result["warnings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|w| w.as_str().unwrap_or_default().contains("task.status")),
            "[{engine}] default reported, not silent: {result}"
        );
        // No missing-field warning here: every referenced field is sampled.
        let referenced_missing = result["warnings"].as_array().unwrap().iter().any(|w| {
            w.as_str()
                .unwrap_or_default()
                .contains("does not provide it")
        });
        assert!(!referenced_missing, "[{engine}] {result}");

        // ---- Draft simulate: integration trigger with a typed sample.
        let (code, result) = dry_run(
            format!("/teams/{}/rules/dry-run", fx.team_id),
            json!({
                "trigger_type": "git_push",
                "condition": {"all": [
                    {"field": "integration.branch", "op": "EQ", "value": "main"},
                    {"field": "integration.commit_count", "op": "EQ", "value": "3"}
                ]},
                "actions": [{"recipients": {"selectors": [], "users": [fx.admin_id.clone()]}}],
                "mode": "simulate",
                "sample": {"fields": {
                    "integration.provider": "github",
                    "integration.event_type": "git_push",
                    "integration.branch": "main",
                    "integration.repository": "octocat/tasker",
                    "integration.actor": "octocat",
                    "integration.commit_count": "3",
                }},
            }),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(
            result["matched"].as_bool(),
            Some(true),
            "[{engine}] {result}"
        );
        assert_eq!(
            result["trace"]["children"][0]["context"].as_str(),
            Some("main"),
            "[{engine}] trace carries the resolved context value"
        );

        // ---- A condition-referenced field absent from the sample is
        //      reported explicitly, never silently treated.
        let (code, result) = dry_run(
            format!("/teams/{}/rules/dry-run", fx.team_id),
            json!({
                "trigger_type": "git_push",
                "condition": {"field": "integration.branch", "op": "EQ", "value": "main"},
                "actions": [{"recipients": {"selectors": [], "users": [fx.admin_id.clone()]}}],
                "mode": "simulate",
                "sample": {"fields": {"integration.provider": "github"}},
            }),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert!(
            result["warnings"].as_array().unwrap().iter().any(|w| {
                let w = w.as_str().unwrap_or_default();
                w.contains("integration.branch") && w.contains("does not provide it")
            }),
            "[{engine}] missing referenced field warns: {result}"
        );

        // ---- Saved-rule simulation: stored immutable version.
        let (code, result) = dry_run(
            format!("/rules/{rule_id}/dry-run"),
            json!({
                "mode": "simulate",
                "sample": {"fields": {
                    "integration.branch": "feature/x",
                    "integration.provider": "github",
                    "integration.event_type": "git_push",
                    "integration.repository": "octocat/tasker",
                    "integration.actor": "octocat",
                }},
            }),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(result["rule_version"].as_i64(), Some(1));
        assert_eq!(
            result["matched"].as_bool(),
            Some(false),
            "[{engine}] branch mismatch"
        );
        // The stored condition is a single compare leaf, not a group.
        let not_trace = &result["trace"];
        assert_eq!(not_trace["kind"].as_str(), Some("compare"));
        assert_eq!(not_trace["result"].as_bool(), Some(false));
        assert_eq!(not_trace["context"].as_str(), Some("feature/x"));
        assert_eq!(not_trace["field"].as_str(), Some("integration.branch"));

        // ---- Request-shape errors stay 422 (unknown sample field, bad
        //      nullability, unknown mode).
        for bad in [
            json!({
                "trigger_type": "git_push",
                "condition": {"field": "integration.branch", "op": "EQ", "value": "main"},
                "actions": [{"recipients": {"selectors": [], "users": [fx.admin_id.clone()]}}],
                "mode": "simulate",
                "sample": {"fields": {"task.status": "todo"}},
            }),
            json!({
                "trigger_type": "task_status_changed",
                "condition": {"field": "task.status", "op": "EQ", "value": "todo"},
                "actions": [{"body": "x"}],
                "mode": "simulate",
                "sample": {"fields": {"task.status": null}},
            }),
            json!({
                "trigger_type": "task_status_changed",
                "condition": {"field": "task.status", "op": "EQ", "value": "todo"},
                "actions": [{"body": "x"}],
                "mode": "explode",
            }),
        ] {
            let (code, _) = dry_run(format!("/teams/{}/rules/dry-run", fx.team_id), bad).await;
            assert_eq!(
                code,
                StatusCode::UNPROCESSABLE_ENTITY,
                "[{engine}] shape error"
            );
        }

        // ---- Authorization: member (no ManageRules) 403; outsider 404.
        let member_email = format!("dry-m-{suffix}@test.local");
        seed_user(&app.db, &member_email, "Dry Member").await;
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/teams/{}/members", fx.team_id))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &owner_session)
                        .body(Body::from(
                            json!({ "email": member_email, "role": "member" }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED);
        let member_session = login_as(&app.app, &member_email, "test-password-123").await;
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/rules/{rule_id}/dry-run"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &member_session)
                        .body(Body::from(json!({"mode": "validate"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::FORBIDDEN, "[{engine}] member 403");
        let fx2 = seed_fixture(&app, &format!("{suffix}-d")).await;
        let owner2 = login_as(
            &app.app,
            &format!("tl-{suffix}-d@test.local"),
            "test-password-123",
        )
        .await;
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/v1/rules/{rule_id}/dry-run"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &owner2)
                        .body(Body::from(json!({"mode": "validate"}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "[{engine}] outsider 404");

        // ---- Side-effect evidence: row counts identical to the baseline
        //      across every table the pipeline could touch.
        let after = snapshot().await;
        assert_eq!(before, after, "[{engine}] zero production side effects");
        let _ = fx2;
    }
}

/// Durable scheduler matrix (Increment 20): schedule-rule authoring
/// (schedule namespace), one-time firing through the standard pipeline with
/// version pinning, catch-up skip policy, lifecycle (pause/resume/cancel/
/// replace), fenced claims, dashboard scheduler metrics, and authorization.
#[tokio::test]
async fn scheduler_matrix() {
    for (engine, url, _admin_url, _db_name) in common_db::test_db_urls().await {
        let app = spawn_app(&url, registry()).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;
        let owner_session = login_as(
            &app.app,
            &format!("tl-{suffix}@test.local"),
            "test-password-123",
        )
        .await;

        let api = |method: &str, path: String, body: Option<Value>| {
            let app = app.app.clone();
            let session = owner_session.clone();
            let method = method.to_string();
            async move {
                let mut builder = Request::builder()
                    .method(method.as_str())
                    .uri(format!("/api/v1{path}"))
                    .header(header::COOKIE, &session);
                let req = if let Some(body) = body {
                    builder = builder.header(header::CONTENT_TYPE, "application/json");
                    builder.body(Body::from(body.to_string())).unwrap()
                } else {
                    builder.body(Body::empty()).unwrap()
                };
                to_response(app.oneshot(req).await.unwrap()).await
            }
        };

        // ---- Author a schedule-triggered rule (schedule.* namespace).
        let (code, rule) = api(
            "POST",
            format!("/teams/{}/rules", fx.team_id),
            Some(json!({
                "name": format!("scheduled-{suffix}"),
                "trigger_type": "schedule",
                "condition": {"field": "schedule.firing", "op": "EQ", "value": "true"},
                "actions": [
                    {"recipients": {"selectors": [], "users": [fx.admin_id.clone()]}}
                ],
                "enabled": true,
            })),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::CREATED,
            "[{engine}] schedule rule created: {rule}"
        );
        let rule_id = rule["id"].as_str().unwrap().to_string();

        // A task.* field on a schedule rule is a namespace violation.
        let (code, _) = api(
            "POST",
            format!("/teams/{}/rules", fx.team_id),
            Some(json!({
                "name": format!("sched-mixed-{suffix}"),
                "trigger_type": "schedule",
                "condition": {"field": "task.status", "op": "EQ", "value": "todo"},
                "actions": [{"body": "x"}],
            })),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] namespace locked"
        );

        // ---- PUT a one-time schedule slightly in the future.
        // Whole seconds: the RFC 3339 round-trip drops sub-second precision.
        let fire_at = (tasker::util::now_ms() + 3_600_000) / 1000 * 1000;
        let fire_iso = time::OffsetDateTime::from_unix_timestamp(fire_at / 1000)
            .unwrap()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        let (code, schedule) = api(
            "PUT",
            format!("/rules/{rule_id}/schedule"),
            Some(json!({
                "kind": "once",
                "at": fire_iso,
                "timezone": "UTC",
            })),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::OK,
            "[{engine}] schedule created: {schedule}"
        );
        assert_eq!(schedule["state"].as_str(), Some("active"));
        assert_eq!(schedule["next_due_at"].as_i64(), Some(fire_at));

        // A once schedule in the past is rejected.
        let past_iso =
            time::OffsetDateTime::from_unix_timestamp(tasker::util::now_ms() / 1000 - 3600)
                .unwrap()
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap();
        let (code, _) = api(
            "PUT",
            format!("/rules/{rule_id}/schedule"),
            Some(json!({"kind": "once", "at": past_iso, "timezone": "UTC"})),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] past once rejected"
        );

        // Unknown timezone rejected.
        let (code, _) = api(
            "PUT",
            format!("/rules/{rule_id}/schedule"),
            Some(json!({
                "kind": "daily", "time": "09:00", "timezone": "Mars/Olympus"
            })),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] bad tz rejected"
        );

        // ---- BEFORE the due time: the dispatcher does nothing.
        {
            let rules_config = tasker::config::RulesWorkerConfig::default();
            let metrics = Metrics::new();
            let _ = tasker::rules::dispatcher::run_once(
                &app.db,
                &rules_config,
                "w-sched-early",
                &metrics,
                &Arc::new(tokio::sync::Semaphore::new(1)),
            )
            .await;
        }
        let before_count = occurrence_count(&app.db, &rule_id).await;
        assert_eq!(before_count, 0, "[{engine}] not due yet — nothing fired");

        // ---- Pull the due time forward (deterministic; no wall-clock sleep)
        //      and fire through the real dispatcher cycle.
        {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.i(tasker::util::now_ms()).s(&rule_id);
            conn.execute(
                "UPDATE automation_schedules SET next_due_at = ? WHERE rule_id = ?",
                args,
            )
            .await
            .unwrap();
        }
        let rules_config = tasker::config::RulesWorkerConfig::default();
        let metrics = Metrics::new();
        let _ = tasker::rules::dispatcher::run_once(
            &app.db,
            &rules_config,
            "w-sched-fire",
            &metrics,
            &Arc::new(tokio::sync::Semaphore::new(1)),
        )
        .await
        .unwrap_or(0);
        // Deliver the resulting intent.
        for _ in 0..5 {
            let claimed = tasker::rules::dispatcher::run_once(
                &app.db,
                &rules_config,
                "w-sched-deliver",
                &metrics,
                &Arc::new(tokio::sync::Semaphore::new(1)),
            )
            .await
            .unwrap_or(0);
            if claimed == 0 {
                break;
            }
        }

        // ---- Pipeline evidence: event + pinned execution + intent + occurrence.
        let (event_type, origin, rule_version, task_id, execution_id) = {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.s(&rule_id);
            let row = conn
                .fetch_optional(
                    "SELECT e.rule_version, e.task_id, e.id AS execution_id, \
                            de.event_type, de.origin \
                     FROM rule_executions e JOIN domain_events de ON de.id = e.event_id \
                     WHERE e.rule_id = ?",
                    args,
                )
                .await
                .unwrap()
                .unwrap();
            (
                row.try_get::<String, _>("event_type").unwrap(),
                row.try_get::<String, _>("origin").unwrap(),
                row.try_get::<i64, _>("rule_version").unwrap(),
                row.try_get::<Option<String>, _>("task_id").unwrap(),
                row.try_get::<String, _>("execution_id").unwrap(),
            )
        };
        assert_eq!(event_type, "schedule_triggered", "[{engine}]");
        assert_eq!(origin, "automation", "[{engine}]");
        assert_eq!(rule_version, 1, "[{engine}] pinned version");
        assert!(task_id.is_none(), "[{engine}] scheduled fires are taskless");

        let (state, occ_version, occ_execution) = {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.s(&rule_id);
            let row = conn
                .fetch_optional(
                    "SELECT state, rule_version, execution_id \
                     FROM automation_schedule_occurrences WHERE rule_id = ?",
                    args,
                )
                .await
                .unwrap()
                .unwrap();
            (
                row.try_get::<String, _>("state").unwrap(),
                row.try_get::<i64, _>("rule_version").unwrap(),
                row.try_get::<Option<String>, _>("execution_id").unwrap(),
            )
        };
        assert_eq!(state, "fired");
        assert_eq!(occ_version, 1);
        assert_eq!(occ_execution.as_deref(), Some(execution_id.as_str()));
        assert_eq!(
            occurrence_count(&app.db, &rule_id).await,
            1,
            "[{engine}] exactly one occurrence (idempotent identity)"
        );

        // Once-schedule completes after firing.
        let (code, schedule_after) = api("GET", format!("/rules/{rule_id}/schedule"), None).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(schedule_after["state"].as_str(), Some("completed"));

        // ---- Idempotency: a second dispatcher cycle cannot re-fire.
        let rules_config2 = tasker::config::RulesWorkerConfig::default();
        let _ = tasker::rules::dispatcher::run_once(
            &app.db,
            &rules_config2,
            "w-sched-again",
            &metrics,
            &Arc::new(tokio::sync::Semaphore::new(1)),
        )
        .await;
        assert_eq!(
            occurrence_count(&app.db, &rule_id).await,
            1,
            "[{engine}] no duplicate occurrence"
        );

        // ---- Catch-up policy: occurrences older than the window are
        //      recorded as skipped, never fired.
        let (code, rule2) = api(
            "POST",
            format!("/teams/{}/rules", fx.team_id),
            Some(json!({
                "name": format!("sched-recurring-{suffix}"),
                "trigger_type": "schedule",
                "condition": {"field": "schedule.firing", "op": "EQ", "value": "true"},
                "actions": [{"recipients": {"selectors": [], "users": [fx.admin_id.clone()]}}],
                "enabled": true,
            })),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED);
        let rule2_id = rule2["id"].as_str().unwrap().to_string();
        let (code, _) = api(
            "PUT",
            format!("/rules/{rule2_id}/schedule"),
            Some(json!({"kind": "daily", "time": "00:00", "timezone": "UTC"})),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        // Overdue by 6 hours (default window is 1 hour): the due occurrence
        // is skipped; the cursor advances into the future.
        {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.i(tasker::util::now_ms() - 6 * 3_600_000).s(&rule2_id);
            conn.execute(
                "UPDATE automation_schedules SET next_due_at = ? WHERE rule_id = ?",
                args,
            )
            .await
            .unwrap();
        }
        let _ = tasker::rules::dispatcher::run_once(
            &app.db,
            &rules_config2,
            "w-sched-catchup",
            &metrics,
            &Arc::new(tokio::sync::Semaphore::new(1)),
        )
        .await;
        let (_skip_state, skip_reason) = {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.s(&rule2_id);
            let row = conn
                .fetch_optional(
                    "SELECT state, skip_reason FROM automation_schedule_occurrences \
                     WHERE rule_id = ?",
                    args,
                )
                .await
                .unwrap()
                .unwrap();
            (
                row.try_get::<String, _>("state").unwrap(),
                row.try_get::<Option<String>, _>("skip_reason").unwrap(),
            )
        };
        assert_eq!(skip_reason.as_deref(), Some("missed_window"));
        let _next_due = {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.s(&rule2_id);
            conn.fetch_optional(
                "SELECT next_due_at FROM automation_schedules WHERE rule_id = ?",
                args,
            )
            .await
            .unwrap()
            .unwrap()
            .try_get::<i64, _>("next_due_at")
            .unwrap()
        };

        // ---- Lifecycle: pause stops firing; resume re-enables; cancel stops.
        let (code, _) = api("POST", format!("/rules/{rule2_id}/schedule/pause"), None).await;
        assert_eq!(code, StatusCode::OK);
        let (code, paused) = api("GET", format!("/rules/{rule2_id}/schedule"), None).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(paused["state"].as_str(), Some("paused"));
        {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.i(tasker::util::now_ms() - 1000).s(&rule2_id);
            conn.execute(
                "UPDATE automation_schedules SET next_due_at = ? WHERE rule_id = ?",
                args,
            )
            .await
            .unwrap();
        }
        let count_before_pause = occurrence_count(&app.db, &rule2_id).await;
        let _ = tasker::rules::dispatcher::run_once(
            &app.db,
            &rules_config2,
            "w-sched-paused",
            &metrics,
            &Arc::new(tokio::sync::Semaphore::new(1)),
        )
        .await;
        assert_eq!(
            occurrence_count(&app.db, &rule2_id).await,
            count_before_pause,
            "[{engine}] paused schedule does not fire"
        );
        let (code, _) = api("POST", format!("/rules/{rule2_id}/schedule/resume"), None).await;
        assert_eq!(code, StatusCode::OK);
        let (code, _) = api("DELETE", format!("/rules/{rule2_id}/schedule"), None).await;
        assert_eq!(code, StatusCode::OK);
        let (code, cancelled) = api("GET", format!("/rules/{rule2_id}/schedule"), None).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(cancelled["state"].as_str(), Some("cancelled"));

        // ---- Dashboard scheduler metrics reflect real state.
        let (code, overview) = api(
            "GET",
            format!("/teams/{}/automation/overview", fx.team_id),
            None,
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(overview["scheduler"]["active"].as_i64(), Some(0));
        assert!(
            overview["scheduler"]["next_fire_at"].is_null(),
            "[{engine}] no active schedules: {overview}"
        );

        // ---- Authorization: manager reads, member 403.
        let manager_email = format!("sched-m-{suffix}@test.local");
        let member_email = format!("sched-r-{suffix}@test.local");
        seed_user(&app.db, &manager_email, "Sched Manager").await;
        seed_user(&app.db, &member_email, "Sched Member").await;
        for (email, role) in [(&manager_email, "manager"), (&member_email, "member")] {
            let (code, _) = to_response(
                app.app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/api/v1/teams/{}/members", fx.team_id))
                            .header(header::CONTENT_TYPE, "application/json")
                            .header(header::COOKIE, &owner_session)
                            .body(Body::from(
                                json!({ "email": email, "role": role }).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap(),
            )
            .await;
            assert_eq!(code, StatusCode::CREATED);
        }
        let manager_session = login_as(&app.app, &manager_email, "test-password-123").await;
        let member_session = login_as(&app.app, &member_email, "test-password-123").await;
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri(format!("/api/v1/rules/{rule_id}/schedule"))
                        .header(header::COOKIE, &manager_session)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] manager reads schedule");
        let (code, _) = to_response(
            app.app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("PUT")
                        .uri(format!("/api/v1/rules/{rule_id}/schedule"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::COOKIE, &member_session)
                        .body(Body::from(
                            json!({"kind": "daily", "time": "09:00", "timezone": "UTC"})
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::FORBIDDEN,
            "[{engine}] member cannot manage"
        );
    }
}

async fn occurrence_count(db: &std::sync::Arc<Database>, rule_id: &str) -> i64 {
    let mut conn = db.conn();
    let mut args = tasker::db::Args::new();
    args.s(rule_id);
    conn.fetch_optional(
        "SELECT COUNT(*) AS n FROM automation_schedule_occurrences WHERE rule_id = ?",
        args,
    )
    .await
    .unwrap()
    .map_or(0, |r| r.try_get::<i64, _>("n").unwrap())
}
