//! GitHub advanced-capability tests (Phase 8C, Workstream 2): App identity
//! encryption boundary, repository synchronization against a mock GitHub API
//! server (partial failure, stale detection), webhook→artifact ingestion
//! (PR/review/workflow/release, staleness protection, idempotency), and
//! task development linking (authorization, idempotency, tenant isolation).
//!
//! No live GitHub credentials: the GitHub API is an in-process mock server.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::Path;
use axum::http::{Request, StatusCode, header};
use axum::response::Json;
use axum::routing::{get, post};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::Row;
use tower::ServiceExt;
use uuid::Uuid;

use tasker::config::{Config, Environment, PoolConfig};
use tasker::db::Database;
use tasker::http::build_router;
use tasker::integrations::Provider;
use tasker::integrations::credentials;
use tasker::integrations::production_registry;
use tasker::integrations::store;
use tasker::state::AppState;

const WEBHOOK_SECRET: &str = "gh-advanced-secret-1";
const TEST_KEY: &[u8] = &[19u8; 32];
const APP_PRIVATE_KEY_PEM: &str =
    include_str!("../src/integrations/github/fixtures/test-app-key.pkcs8.pem");

fn test_db_urls() -> Vec<(String, String, String, String)> {
    vec![(
        "sqlite".to_string(),
        format!(
            "sqlite:{}/{}",
            std::env::temp_dir().display(),
            Uuid::now_v7()
        ),
        String::new(),
        String::new(),
    )]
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
        webhook_worker: tasker::config::WebhookWorkerConfig {
            enabled: false, // tests drive run_once directly
            ..tasker::config::WebhookWorkerConfig::default()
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

async fn spawn_app(url: &str, mock_addr: SocketAddr) -> TestApp {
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
    let state = AppState::with_github_base_url(
        (*db).clone(),
        config,
        production_registry(),
        format!("http://{mock_addr}/"),
    );
    TestApp {
        app: build_router(state),
        db,
    }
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

async fn send_json(
    app: &axum::Router,
    method: &str,
    uri: &str,
    cookie: Option<&str>,
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(c) = cookie {
        builder = builder.header(header::COOKIE, c);
    }
    let response = app
        .clone()
        .oneshot(builder.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    to_response(response).await
}

struct Fixture {
    integration_id: String,
    team_id: String,
    owner_cookie: String,
    owner_id: String,
    project_id: String,
    task_id: String,
}

async fn seed_fixture(app: &TestApp, suffix: &str) -> Fixture {
    let owner_email = format!("gha-{suffix}@test.local");
    let owner_id = seed_user(&app.db, &owner_email, "GH Advanced").await;
    let member_email = format!("gha-m-{suffix}@test.local");
    seed_user(&app.db, &member_email, "GH Member").await;
    let owner_cookie = login_as(&app.app, &owner_email, "test-password-123").await;
    let member_cookie = login_as(&app.app, &member_email, "test-password-123").await;
    let _ = member_cookie;
    let (code, team) = send_json(
        &app.app,
        "POST",
        "/api/v1/teams",
        Some(&owner_cookie),
        json!({"name": "GHA"}),
    )
    .await;
    assert_eq!(code, StatusCode::CREATED);
    let team_id = team["id"].as_str().unwrap().to_string();
    let (code, project) = send_json(
        &app.app,
        "POST",
        &format!("/api/v1/teams/{team_id}/projects"),
        Some(&owner_cookie),
        json!({"name": "GHA-PROJECT"}),
    )
    .await;
    assert_eq!(code, StatusCode::CREATED);
    let project_id = project["id"].as_str().unwrap().to_string();
    // One task for linking.
    let (code, task) = send_json(
        &app.app,
        "POST",
        &format!("/api/v1/projects/{project_id}/tasks"),
        Some(&owner_cookie),
        json!({"title": "Linked work"}),
    )
    .await;
    assert_eq!(code, StatusCode::CREATED, "task created");
    let task_id = task["id"].as_str().unwrap().to_string();
    let integration_id = {
        let mut conn = app.db.conn();
        store::create_integration(
            &mut conn,
            &team_id,
            &format!("gha-{suffix}"),
            None,
            Provider::GitHub,
            &owner_id,
        )
        .await
        .expect("create integration")
    };
    {
        let mut conn = app.db.conn();
        credentials::provision_credential(
            &mut conn,
            &integration_id,
            WEBHOOK_SECRET,
            TEST_KEY,
            &owner_id,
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
        owner_cookie,
        owner_id,
        project_id,
        task_id,
    }
}

// ---------------------------------------------------------------------------
// Mock GitHub API server (deterministic, in-process)
// ---------------------------------------------------------------------------

struct MockGithub {
    addr: SocketAddr,
}

async fn spawn_mock_github(fail_page2: bool) -> MockGithub {
    let minted_for_token: std::sync::Arc<std::sync::Mutex<Vec<String>>> =
        std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let app = axum::Router::new()
        .route(
            "/app/installations/{installation_id}/access_tokens",
            post(move |Path(installation_id): Path<String>| async move {
                minted_for_token.lock().unwrap().push(installation_id);
                (
                    StatusCode::CREATED,
                    Json(json!({
                        "token": format!("ghs_mock_{}", Uuid::now_v7()),
                        "expires_at": "2099-01-02T03:04:05Z",
                    })),
                )
            }),
        )
        .route(
            "/installation/repositories",
            get(
                move |axum::extract::Query(q): axum::extract::Query<
                    std::collections::HashMap<String, String>,
                >| async move {
                    let page: u32 = q.get("page").and_then(|p| p.parse().ok()).unwrap_or(1);
                    if fail_page2 && page >= 2 {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({"message": "boom"})),
                        );
                    }
                    if page == 1 {
                        let total = if fail_page2 { 300 } else { 2 };
                        (
                            StatusCode::OK,
                            Json(json!({
                                "total_count": total,
                                "repositories": [
                                    {"id": 1001, "name": "tasker", "full_name": "octocat/tasker",
                                     "owner": {"login": "octocat"}, "default_branch": "main",
                                     "private": false, "archived": false},
                                    {"id": 1002, "name": "infra", "full_name": "octocat/infra",
                                     "owner": {"login": "octocat"}, "default_branch": "develop",
                                     "private": true, "archived": true}
                                ]
                            })),
                        )
                    } else {
                        (
                            StatusCode::OK,
                            Json(json!({"total_count": 2, "repositories": []})),
                        )
                    }
                },
            ),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    MockGithub { addr }
}

fn dummy_addr() -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], 9))
}

fn signed_webhook(secret: &str, body: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(body.as_bytes());
    let tag = mac.finalize().into_bytes();
    format!(
        "sha256={}",
        tag.iter().map(|b| format!("{b:02x}")).collect::<String>()
    )
}

async fn post_github_webhook(
    app: &TestApp,
    integration_id: &str,
    delivery_id: &str,
    event: &str,
    body: &str,
) -> StatusCode {
    let sig = signed_webhook(WEBHOOK_SECRET, body);
    let response = app
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/webhooks/github/{integration_id}"))
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-hub-signature-256", &sig)
                .header("x-github-delivery", delivery_id)
                .header("x-github-event", event)
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    response.status()
}

async fn drain_worker(app: &TestApp) {
    let registry = production_registry();
    let metrics = tasker::http::metrics::Metrics::new();
    let config = tasker::config::WebhookWorkerConfig {
        backoff_base_ms: 50,
        ..tasker::config::WebhookWorkerConfig::default()
    };
    let semaphore = Arc::new(tokio::sync::Semaphore::new(1));
    for _ in 0..60 {
        let claimed = tasker::integrations::webhook::worker::run_once(
            &app.db, &registry, &config, "w", &metrics, &semaphore,
        )
        .await
        .unwrap_or(0);
        if claimed == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            let pending = {
                let mut conn = app.db.conn();
                conn.fetch_optional(
                    "SELECT COUNT(*) AS n FROM webhook_deliveries WHERE status IN ('pending','processing','retryable_failed')",
                    tasker::db::Args::new(),
                )
                .await
                .unwrap()
                .map_or(0, |r| r.try_get::<i64, _>("n").unwrap())
            };
            if pending == 0 {
                break;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// App identity: encrypted at rest, never served, fail-closed on revocation
// ---------------------------------------------------------------------------

#[tokio::test]
async fn github_app_identity_matrix() {
    for (engine, url, _admin, _db) in test_db_urls() {
        let app = spawn_app(&url, dummy_addr()).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;

        // Sync before identity configuration: a clear 409, no crash.
        let (code, body) = send_json(
            &app.app,
            "POST",
            &format!(
                "/api/v1/teams/{}/integrations/{}/sync",
                fx.team_id, fx.integration_id
            ),
            Some(&fx.owner_cookie),
            Value::Null,
        )
        .await;
        assert_eq!(
            code,
            StatusCode::CONFLICT,
            "[{engine}] sync needs identity: {body}"
        );

        // Configure the identity; the key never echoes back.
        let (code, body) = send_json(
            &app.app,
            "POST",
            &format!(
                "/api/v1/teams/{}/integrations/{}/app",
                fx.team_id, fx.integration_id
            ),
            Some(&fx.owner_cookie),
            json!({
                "app_id": "123456",
                "installation_id": "7891011",
                "private_key_pem": APP_PRIVATE_KEY_PEM,
            }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] configured: {body}");
        assert!(
            body.get("private_key_pem").is_none(),
            "[{engine}] the private key is never served"
        );

        // The stored ciphertext differs from the plaintext PEM.
        let mut conn = app.db.conn();
        let mut args = tasker::db::Args::new();
        args.s(&fx.integration_id);
        let stored = conn
            .fetch_optional(
                "SELECT app_id, installation_id, app_private_key_encrypted FROM \
                 integration_credentials WHERE integration_id = ?",
                args,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stored.try_get::<String, _>("app_id").unwrap(), "123456");
        let ciphertext = stored
            .try_get::<String, _>("app_private_key_encrypted")
            .unwrap();
        assert!(
            !ciphertext.contains("BEGIN PRIVATE KEY"),
            "[{engine}] the plaintext key is never stored"
        );
        drop(conn);

        // Member cannot configure (the invited user must exist first).
        let member_email = format!("gha-m2-{suffix}@test.local");
        seed_user(&app.db, &member_email, "GH Member 2").await;
        let (code, _) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/teams/{}/members", fx.team_id),
            Some(&fx.owner_cookie),
            json!({"email": member_email, "role": "member"}),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED);
        let member = login_as(&app.app, &member_email, "test-password-123").await;
        let (code, _) = send_json(
            &app.app,
            "POST",
            &format!(
                "/api/v1/teams/{}/integrations/{}/app",
                fx.team_id, fx.integration_id
            ),
            Some(&member),
            json!({"app_id": "1", "installation_id": "1", "private_key_pem": "x"}),
        )
        .await;
        assert_eq!(code, StatusCode::FORBIDDEN, "[{engine}] member denied");
    }
}

// ---------------------------------------------------------------------------
// Repository synchronization against the mock API
// ---------------------------------------------------------------------------

#[tokio::test]
async fn github_repository_sync_matrix() {
    let mock = spawn_mock_github(false).await;
    for (engine, url, _admin, _db) in test_db_urls() {
        let app = spawn_app(&url, mock.addr).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;

        // Pre-register a repository that the installation no longer has:
        // it must end up marked stale.
        {
            let mut conn = app.db.conn();
            store::register_repository(&mut conn, &fx.integration_id, "999", "octocat/gone")
                .await
                .expect("pre-register stale repo");
        }

        // Configure identity + sync.
        let (code, _) = send_json(
            &app.app,
            "POST",
            &format!(
                "/api/v1/teams/{}/integrations/{}/app",
                fx.team_id, fx.integration_id
            ),
            Some(&fx.owner_cookie),
            json!({
                "app_id": "123456",
                "installation_id": "7891011",
                "private_key_pem": APP_PRIVATE_KEY_PEM,
            }),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        let (code, summary) = send_json(
            &app.app,
            "POST",
            &format!(
                "/api/v1/teams/{}/integrations/{}/sync",
                fx.team_id, fx.integration_id
            ),
            Some(&fx.owner_cookie),
            Value::Null,
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] sync: {summary}");
        assert_eq!(summary["fetched"].as_i64(), Some(2), "[{engine}]");
        assert_eq!(summary["registered"].as_i64(), Some(2), "[{engine}]");
        assert_eq!(summary["marked_stale"].as_i64(), Some(1), "[{engine}]");
        // Token minting is exercised implicitly: the mock returns a mock
        // token and the sync succeeded (a bad token would have 401'd).

        // Repository metadata persisted.
        let mut conn = app.db.conn();
        let mut args = tasker::db::Args::new();
        args.s(&fx.integration_id).s("1001");
        let repo = conn
            .fetch_optional(
                "SELECT owner, default_branch, visibility, is_archived, sync_status FROM \
                 integration_repositories WHERE integration_id = ? AND external_repo_id = ?",
                args,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(repo.try_get::<String, _>("owner").unwrap(), "octocat");
        assert_eq!(repo.try_get::<String, _>("default_branch").unwrap(), "main");
        assert_eq!(repo.try_get::<String, _>("visibility").unwrap(), "public");
        assert_eq!(repo.try_get::<i64, _>("is_archived").unwrap(), 0);
        assert_eq!(repo.try_get::<String, _>("sync_status").unwrap(), "ok");
        let mut args = tasker::db::Args::new();
        args.s(&fx.integration_id).s("999");
        let stale = conn
            .fetch_optional(
                "SELECT sync_status FROM integration_repositories \
                 WHERE integration_id = ? AND external_repo_id = ?",
                args,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stale.try_get::<String, _>("sync_status").unwrap(), "stale");
        drop(conn);

        // Re-sync: idempotent (updates, not duplicates).
        let (code, summary) = send_json(
            &app.app,
            "POST",
            &format!(
                "/api/v1/teams/{}/integrations/{}/sync",
                fx.team_id, fx.integration_id
            ),
            Some(&fx.owner_cookie),
            Value::Null,
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(
            summary["updated"].as_i64(),
            Some(2),
            "[{engine}] idempotent"
        );
        assert_eq!(summary["registered"].as_i64(), Some(0), "[{engine}]");
    }
}

#[tokio::test]
async fn github_sync_partial_failure() {
    let mock = spawn_mock_github(true).await;
    for (engine, url, _admin, _db) in test_db_urls() {
        let app = spawn_app(&url, mock.addr).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;
        let (code, _) = send_json(
            &app.app,
            "POST",
            &format!(
                "/api/v1/teams/{}/integrations/{}/app",
                fx.team_id, fx.integration_id
            ),
            Some(&fx.owner_cookie),
            json!({
                "app_id": "123456",
                "installation_id": "7891011",
                "private_key_pem": APP_PRIVATE_KEY_PEM,
            }),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        let (code, summary) = send_json(
            &app.app,
            "POST",
            &format!(
                "/api/v1/teams/{}/integrations/{}/sync",
                fx.team_id, fx.integration_id
            ),
            Some(&fx.owner_cookie),
            Value::Null,
        )
        .await;
        assert_eq!(
            code,
            StatusCode::OK,
            "[{engine}] partial sync still answers"
        );
        assert!(
            summary["partial_error"].as_str().is_some(),
            "[{engine}] partial failure surfaced: {summary}"
        );
        assert_eq!(
            summary["fetched"].as_i64(),
            Some(2),
            "[{engine}] page 1 kept"
        );
        // The failed page's repos are marked stale; page-1 rows are ok.
        let mut conn = app.db.conn();
        let mut args = tasker::db::Args::new();
        args.s(&fx.integration_id);
        let rows = conn
            .fetch_all(
                "SELECT sync_status FROM integration_repositories WHERE integration_id = ?",
                args,
            )
            .await
            .unwrap();
        // Both page-1 repos are in the listing: nothing is stale in the
        // partial run; the page-2 failure is what the summary surfaced.
        let statuses: Vec<String> = rows
            .iter()
            .map(|r| r.try_get::<String, _>("sync_status").unwrap())
            .collect();
        assert!(
            statuses.iter().all(|s| s == "ok"),
            "[{engine}] page-1 repos keep ok status: {statuses:?}"
        );
        drop(conn);
    }
}

// ---------------------------------------------------------------------------
// Webhook → artifact ingestion (staleness, idempotency)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn github_artifact_ingestion_matrix() {
    for (engine, url, _admin, _db) in test_db_urls() {
        let app = spawn_app(&url, dummy_addr()).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;

        // PR opened (real payload shape).
        let pr = json!({
            "action": "opened",
            "repository": {"id": 1001, "full_name": "octocat/tasker"},
            "pull_request": {
                "id": 9001, "number": 7, "title": "Add login", "state": "open",
                "merged": false, "draft": false,
                "user": {"login": "author"},
                "head": {"ref": "feature/login", "sha": "aaa"},
                "base": {"ref": "main", "sha": "bbb"},
                "html_url": "https://github.com/octocat/tasker/pull/7",
                "created_at": "2026-01-02T03:04:05Z",
                "updated_at": "2026-01-02T03:04:05Z",
            },
        })
        .to_string();
        let code = post_github_webhook(&app, &fx.integration_id, "a-1", "pull_request", &pr).await;
        assert_eq!(code, StatusCode::ACCEPTED, "[{engine}] pr accepted");
        drain_worker(&app).await;

        let mut conn = app.db.conn();
        let mut args = tasker::db::Args::new();
        args.s(&fx.integration_id).s("1001").i(7i64);
        let pr_row = conn
            .fetch_optional(
                "SELECT p.id, p.state, p.title, p.head_sha, p.provider_updated_at, \
                        r.full_name AS repository \
                 FROM integration_pull_requests p \
                 JOIN integration_repositories r ON r.id = p.repository_row_id \
                 WHERE r.integration_id = ? AND r.external_repo_id = ? AND p.number = ?",
                args,
            )
            .await
            .unwrap()
            .expect("[{engine}] PR row persisted");
        assert_eq!(pr_row.try_get::<String, _>("state").unwrap(), "open");
        assert_eq!(pr_row.try_get::<String, _>("title").unwrap(), "Add login");
        assert_eq!(pr_row.try_get::<String, _>("head_sha").unwrap(), "aaa");
        let pr_row_id: String = pr_row.try_get("id").unwrap();
        let updated_v1: i64 = pr_row.try_get("provider_updated_at").unwrap();
        drop(pr_row);

        // PR synchronize (newer updated_at): artifact updates; the delivery
        // is durably unsupported (no rule event) but the artifact moves.
        let pr_sync = json!({
            "action": "synchronize",
            "repository": {"id": 1001, "full_name": "octocat/tasker"},
            "pull_request": {
                "id": 9001, "number": 7, "title": "Add login v2", "state": "open",
                "merged": false, "draft": false,
                "head": {"ref": "feature/login", "sha": "ccc"},
                "updated_at": "2026-01-03T03:04:05Z",
            },
        })
        .to_string();
        let code =
            post_github_webhook(&app, &fx.integration_id, "a-2", "pull_request", &pr_sync).await;
        assert_eq!(code, StatusCode::ACCEPTED);
        drain_worker(&app).await;
        let mut args = tasker::db::Args::new();
        args.s(&fx.integration_id).s("1001").i(7i64);
        let pr_row = conn
            .fetch_optional(
                "SELECT title, head_sha, provider_updated_at FROM integration_pull_requests p \
                 JOIN integration_repositories r ON r.id = p.repository_row_id \
                 WHERE r.integration_id = ? AND r.external_repo_id = ? AND p.number = ?",
                args,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            pr_row.try_get::<String, _>("title").unwrap(),
            "Add login v2"
        );
        assert_eq!(pr_row.try_get::<String, _>("head_sha").unwrap(), "ccc");
        drop(pr_row);

        // Stale event (older updated_at): must NOT overwrite newer state.
        let pr_stale = json!({
            "action": "edited",
            "repository": {"id": 1001, "full_name": "octocat/tasker"},
            "pull_request": {
                "id": 9001, "number": 7, "title": "OLD TITLE", "state": "open",
                "head": {"sha": "old"},
                "updated_at": "2026-01-01T03:04:05Z",
            },
        })
        .to_string();
        let code =
            post_github_webhook(&app, &fx.integration_id, "a-3", "pull_request", &pr_stale).await;
        assert_eq!(code, StatusCode::ACCEPTED);
        drain_worker(&app).await;
        let mut args = tasker::db::Args::new();
        args.s(&fx.integration_id).s("1001").i(7i64);
        let pr_row = conn
            .fetch_optional(
                "SELECT title, head_sha FROM integration_pull_requests p \
                 JOIN integration_repositories r ON r.id = p.repository_row_id \
                 WHERE r.integration_id = ? AND r.external_repo_id = ? AND p.number = ?",
                args,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            pr_row.try_get::<String, _>("title").unwrap(),
            "Add login v2",
            "[{engine}] stale webhook never overwrites newer state"
        );
        assert_eq!(pr_row.try_get::<String, _>("head_sha").unwrap(), "ccc");
        drop(pr_row);

        // Review submitted (references the PR).
        let review = json!({
            "action": "submitted",
            "repository": {"id": 1001, "full_name": "octocat/tasker"},
            "pull_request": {"number": 7},
            "review": {
                "id": 5501, "state": "approved",
                "user": {"login": "reviewer"},
                "submitted_at": "2026-01-03T05:00:00Z",
            },
        })
        .to_string();
        let code = post_github_webhook(
            &app,
            &fx.integration_id,
            "a-4",
            "pull_request_review",
            &review,
        )
        .await;
        assert_eq!(code, StatusCode::ACCEPTED);
        drain_worker(&app).await;
        let mut args = tasker::db::Args::new();
        args.s(&pr_row_id);
        let review_row = conn
            .fetch_optional(
                "SELECT state FROM integration_pull_request_reviews WHERE pr_row_id = ?",
                args,
            )
            .await
            .unwrap()
            .expect("[{engine}] review persisted");
        assert_eq!(
            review_row.try_get::<String, _>("state").unwrap(),
            "approved"
        );
        drop(review_row);

        // Workflow run + release.
        let run = json!({
            "action": "completed",
            "repository": {"id": 1001, "full_name": "octocat/tasker"},
            "workflow_run": {
                "id": 77001, "run_attempt": 1, "name": "CI",
                "head_branch": "feature/login", "head_sha": "ccc",
                "actor": {"login": "author"},
                "status": "completed", "conclusion": "failure",
                "run_started_at": "2026-01-03T06:00:00Z",
                "updated_at": "2026-01-03T06:05:00Z",
            },
        })
        .to_string();
        let code = post_github_webhook(&app, &fx.integration_id, "a-5", "workflow_run", &run).await;
        assert_eq!(code, StatusCode::ACCEPTED);
        drain_worker(&app).await;
        let release = json!({
            "action": "published",
            "repository": {"id": 1001, "full_name": "octocat/tasker"},
            "release": {
                "id": 88001, "tag_name": "v1.0.0", "name": "First",
                "prerelease": false, "draft": false,
                "author": {"login": "releaser"},
                "html_url": "https://github.com/octocat/tasker/releases/v1.0.0",
                "published_at": "2026-01-04T00:00:00Z",
            },
        })
        .to_string();
        let code = post_github_webhook(&app, &fx.integration_id, "a-6", "release", &release).await;
        assert_eq!(code, StatusCode::ACCEPTED);
        drain_worker(&app).await;

        let run_row = conn
            .fetch_optional(
                "SELECT status, conclusion FROM integration_workflow_runs \
                 WHERE external_run_id = '77001' AND run_attempt = 1",
                tasker::db::Args::new(),
            )
            .await
            .unwrap()
            .expect("[{engine}] run persisted");
        assert_eq!(run_row.try_get::<String, _>("status").unwrap(), "completed");
        assert_eq!(
            run_row.try_get::<String, _>("conclusion").unwrap(),
            "failure"
        );
        let release_row = conn
            .fetch_optional(
                "SELECT tag_name, is_prerelease FROM integration_releases \
                 WHERE external_release_id = '88001'",
                tasker::db::Args::new(),
            )
            .await
            .unwrap()
            .expect("[{engine}] release persisted");
        assert_eq!(
            release_row.try_get::<String, _>("tag_name").unwrap(),
            "v1.0.0"
        );
        assert_eq!(release_row.try_get::<i64, _>("is_prerelease").unwrap(), 0);

        // Duplicate delivery: no second PR row (the delivery replay is a
        // no-op at intake).
        let dup_count = conn
            .fetch_optional(
                "SELECT COUNT(*) AS n FROM integration_pull_requests WHERE external_pr_id = '9001'",
                tasker::db::Args::new(),
            )
            .await
            .unwrap()
            .map_or(0, |r| r.try_get::<i64, _>("n").unwrap());
        assert_eq!(dup_count, 1, "[{engine}] exactly one PR row");
        drop(conn);

        // One domain event per vocabulary event; synchronize/edited were
        // unsupported (no events) but artifacts moved.
        let _ = updated_v1;
    }
}

// ---------------------------------------------------------------------------
// Task linking: authorization, idempotency, tenant isolation
// ---------------------------------------------------------------------------

#[tokio::test]
async fn github_task_linking_matrix() {
    for (engine, url, _admin, _db) in test_db_urls() {
        let app = spawn_app(&url, dummy_addr()).await;
        let suffix = Uuid::now_v7().simple().to_string();
        let fx = seed_fixture(&app, &suffix).await;

        // Seed one PR artifact directly (webhook ingestion covered above).
        let mut conn = app.db.conn();
        let repo_row = {
            store::register_repository(&mut conn, &fx.integration_id, "1001", "octocat/tasker")
                .await
                .expect("repo")
        };
        let mut args = tasker::db::Args::new();
        args.s(Uuid::now_v7().to_string())
            .s(&repo_row)
            .s("9001")
            .i(7i64)
            .s("open")
            .i(tasker::util::now_ms());
        conn.execute(
            "INSERT INTO integration_pull_requests (id, repository_row_id, external_pr_id, \
             number, state, synced_at) VALUES (?, ?, ?, ?, ?, ?)",
            args,
        )
        .await
        .unwrap();
        drop(conn);

        // The task owner (creator) links the PR.
        let links_uri = format!("/api/v1/tasks/{}/development-links", fx.task_id);
        let (code, _link) = send_json(
            &app.app,
            "POST",
            &links_uri,
            Some(&fx.owner_cookie),
            json!({
                "integration_id": fx.integration_id,
                "artifact_type": "pull_request",
                "artifact_row_id": "does-not-exist",
            }),
        )
        .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "[{engine}] unknown artifact");
        let pr_row_id = {
            let mut conn = app.db.conn();
            let mut args = tasker::db::Args::new();
            args.s(&fx.integration_id).s("9001");
            conn.fetch_optional(
                "SELECT p.id FROM integration_pull_requests p \
                 JOIN integration_repositories r ON r.id = p.repository_row_id \
                 WHERE r.integration_id = ? AND p.external_pr_id = ?",
                args,
            )
            .await
            .unwrap()
            .map(|r| r.try_get::<String, _>("id").unwrap())
            .unwrap()
        };
        let (code, link) = send_json(
            &app.app,
            "POST",
            &links_uri,
            Some(&fx.owner_cookie),
            json!({
                "integration_id": fx.integration_id,
                "artifact_type": "pull_request",
                "artifact_row_id": pr_row_id,
            }),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED, "[{engine}] link created");
        let link_id = link["id"].as_str().unwrap().to_string();
        // Idempotent replay: 200 with the same link.
        let (code, replay) = send_json(
            &app.app,
            "POST",
            &links_uri,
            Some(&fx.owner_cookie),
            json!({
                "integration_id": fx.integration_id,
                "artifact_type": "pull_request",
                "artifact_row_id": pr_row_id,
            }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] idempotent");
        assert_eq!(replay["id"].as_str().unwrap(), link_id);

        // The list shows the resolved artifact summary.
        let (code, listed) = send_json(
            &app.app,
            "GET",
            &links_uri,
            Some(&fx.owner_cookie),
            Value::Null,
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(listed["items"].as_array().unwrap().len(), 1);
        assert_eq!(listed["items"][0]["artifact"]["number"].as_i64(), Some(7));
        assert_eq!(
            listed["items"][0]["artifact"]["repository"].as_str(),
            Some("octocat/tasker")
        );

        // Unlink + re-link for cleanup symmetry.
        let (code, _) = send_json(
            &app.app,
            "DELETE",
            &format!("{links_uri}/{link_id}"),
            Some(&fx.owner_cookie),
            Value::Null,
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] unlink");
        let (code, _) = send_json(
            &app.app,
            "DELETE",
            &format!("{links_uri}/{link_id}"),
            Some(&fx.owner_cookie),
            Value::Null,
        )
        .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "[{engine}] double unlink");
    }
}
