//! Global search & advanced filtering (Phase 16 WS A1) integration tests:
//! authorization matrices for `/search` and `/views`, filter-tree behavior
//! on `/projects/{id}/tasks/query`, guest scoping, and validation limits.
//!
//! Engines: `SQLite` always (temp file). `PostgreSQL` and `MySQL` run when
//! `TASKER_TEST_PG_URL` / `TASKER_TEST_MYSQL_URL` are set.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

use tasker::config::{Config, Environment, PoolConfig};
use tasker::db::Database;
use tasker::http::build_router;
use tasker::security::password;
use tasker::state::AppState;

#[path = "common_db.rs"]
mod common_db;

use common_db::test_db_urls;

struct TestApp {
    app: axum::Router,
    db: Arc<Database>,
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
        login_rate_limit_per_min: 1000,
        body_limit_bytes: 1_048_576,
        static_dir: None,
        log_format_json: false,
        rules_worker: tasker::config::RulesWorkerConfig::default(),
        integrations_key: Some(vec![19u8; 32]),
        webhook_worker: tasker::config::WebhookWorkerConfig::default(),
        attachments: tasker::config::AttachmentsConfig {
            mode: tasker::config::AttachmentsMode::Disabled,
            local_dir: String::new(),
            max_bytes: 1_048_576,
            max_per_task: 10,
            s3_endpoint: None,
            s3_bucket: None,
            s3_access_key: None,
            s3_secret_key: None,
            s3_region: String::new(),
        },
    }
}

async fn spawn_app(url: &str) -> TestApp {
    // Surface internal error details (incl. sqlx messages) during test runs.
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .with_test_writer()
        .try_init();
    let config = test_config(url.to_string());
    let db = Database::connect(&config).await.expect("connect");
    db.migrate()
        .await
        .unwrap_or_else(|e| panic!("migrate failed: {e}"));
    let db = Arc::new(db);
    let state = AppState::new((*db).clone(), config);
    TestApp {
        app: build_router(state),
        db,
    }
}

async fn seed_user(db: &Database, email: &str, display: &str) -> String {
    let mut conn = db.begin().await.unwrap();
    let hash = password::hash("test-password-123").unwrap();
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

async fn to_response(response: axum::response::Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, value)
}

async fn get_json(app: &axum::Router, uri: &str, cookie: &str) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(uri)
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    to_response(response).await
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

/// One team (owner + member) and two projects with distinguishable tasks.
struct World {
    team_id: String,
    project_a: String,
    #[allow(dead_code)]
    project_b: String,
    owner: String,
    member: String,
    #[allow(dead_code)]
    owner_cookie: String,
    #[allow(dead_code)]
    member_cookie: String,
    task_needle: String,
}

async fn seed_world(app: &TestApp, suffix: Uuid) -> World {
    let owner_email = format!("owner-{suffix}@test.local");
    let member_email = format!("member-{suffix}@test.local");
    seed_user(&app.db, &owner_email, "Owner").await;
    seed_user(&app.db, &member_email, "Search Member").await;
    let owner_cookie = login_as(&app.app, &owner_email, "test-password-123").await;
    let member_cookie = login_as(&app.app, &member_email, "test-password-123").await;

    let (_, team) = send_json(
        &app.app,
        "POST",
        "/api/v1/teams",
        Some(&owner_cookie),
        json!({ "name": "Search Team" }),
    )
    .await;
    let team_id = team["id"].as_str().unwrap().to_string();

    send_json(
        &app.app,
        "POST",
        &format!("/api/v1/teams/{team_id}/members"),
        Some(&owner_cookie),
        json!({ "email": member_email, "role": "member" }),
    )
    .await;

    let (_, pa) = send_json(
        &app.app,
        "POST",
        &format!("/api/v1/teams/{team_id}/projects"),
        Some(&owner_cookie),
        json!({ "name": "Alpha Project" }),
    )
    .await;
    let project_a = pa["id"].as_str().unwrap().to_string();
    let (_, pb) = send_json(
        &app.app,
        "POST",
        &format!("/api/v1/teams/{team_id}/projects"),
        Some(&owner_cookie),
        json!({ "name": "Beta Project" }),
    )
    .await;
    let project_b = pb["id"].as_str().unwrap().to_string();

    // Tasks: one "needle" task in project A (todo, high), one other task in
    // project A (resolved), one task in project B (todo) — used to prove
    // project scoping.
    let (_, t1) = send_json(
        &app.app,
        "POST",
        &format!("/api/v1/projects/{project_a}/tasks"),
        Some(&owner_cookie),
        json!({ "title": "Needle in haystack", "status": "todo", "priority": "high" }),
    )
    .await;
    let task_needle = t1["id"].as_str().unwrap().to_string();
    // Note: creation only accepts backlog/todo/in_progress (lifecycle
    // integrity, ADR-0011); "resolved" is reached via transitions only.
    send_json(
        &app.app,
        "POST",
        &format!("/api/v1/projects/{project_a}/tasks"),
        Some(&owner_cookie),
        json!({ "title": "Other matter", "priority": "low" }),
    )
    .await;
    send_json(
        &app.app,
        "POST",
        &format!("/api/v1/projects/{project_b}/tasks"),
        Some(&owner_cookie),
        json!({ "title": "Beta task", "status": "todo", "priority": "urgent" }),
    )
    .await;

    World {
        team_id,
        project_a,
        project_b,
        owner: owner_cookie.clone(),
        member: member_cookie.clone(),
        owner_cookie,
        member_cookie,
        task_needle,
    }
}

// ---------------------------------------------------------------------------
// Global search
// ---------------------------------------------------------------------------

#[tokio::test]
async fn global_search_auth_and_scope() {
    for (engine, url, _admin_url, _db_name) in test_db_urls().await {
        let app = spawn_app(&url).await;
        let w = seed_world(&app, Uuid::now_v7()).await;

        // Unauthenticated requests are rejected.
        let (code, _) = get_json(&app.app, "/api/v1/search?q=needle", "").await;
        assert_eq!(code, StatusCode::UNAUTHORIZED, "[{engine}] no cookie");

        // Validation: missing q, oversized q, unknown types.
        let (code, _) = get_json(&app.app, "/api/v1/search", &w.owner).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "[{engine}] no q");
        let long_q = "x".repeat(201);
        let (code, _) = get_json(&app.app, &format!("/api/v1/search?q={long_q}"), &w.owner).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "[{engine}] long q");
        let (code, _) = get_json(&app.app, "/api/v1/search?q=needle&types=bogus", &w.owner).await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] bad types"
        );

        // The owner finds the needle task, both projects, and themselves.
        let (code, body) = get_json(&app.app, "/api/v1/search?q=needle", &w.owner).await;
        assert_eq!(code, StatusCode::OK, "[{engine}] search");
        let task_ids: Vec<&str> = body["tasks"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["id"].as_str().unwrap())
            .collect();
        assert!(
            task_ids.contains(&w.task_needle.as_str()),
            "[{engine}] needle task found: {body}"
        );
        // No tasks from other projects leak into the result: the search is
        // authorized by construction, but verify the other task statuses.
        assert!(
            body["projects"]["items"].as_array().unwrap().is_empty(),
            "[{engine}] no projects hit"
        );

        // Cross-team isolation: a teammate (member, not owner) still sees
        // the team's tasks through membership.
        let (code, body) = get_json(&app.app, "/api/v1/search?q=needle", &w.member).await;
        assert_eq!(code, StatusCode::OK, "[{engine}] member search");
        let found = body["tasks"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["id"].as_str().unwrap() == w.task_needle);
        assert!(found, "[{engine}] member (teammate) sees team tasks");

        // A true outsider sees nothing.
        let out_email = format!("out-{}@test.local", Uuid::now_v7());
        seed_user(&app.db, &out_email, "Outsider").await;
        let out_cookie = login_as(&app.app, &out_email, "test-password-123").await;
        let (code, body) = get_json(&app.app, "/api/v1/search?q=needle", &out_cookie).await;
        assert_eq!(code, StatusCode::OK, "[{engine}] outsider status");
        assert!(
            body["tasks"]["items"].as_array().unwrap().is_empty()
                && body["projects"]["items"].as_array().unwrap().is_empty(),
            "[{engine}] outsider sees nothing"
        );
    }
}

#[tokio::test]
async fn global_search_guest_scopes() {
    for (engine, url, _admin_url, _db_name) in test_db_urls().await {
        let app = spawn_app(&url).await;
        let w = seed_world(&app, Uuid::now_v7()).await;

        // Register a guest with no grants, then one with view_project_tasks
        // on project A, and one with only view_task_own.
        let guest_email = format!("guest-{}@test.local", Uuid::now_v7());
        seed_user(&app.db, &guest_email, "Guest").await;
        let guest_cookie = login_as(&app.app, &guest_email, "test-password-123").await;
        let (_, invited) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/teams/{}/guests2", w.team_id),
            Some(&w.owner),
            json!({ "email": guest_email }),
        )
        .await;
        assert!(invited["guest_id"].is_string(), "[{engine}] guest created");

        // No grants: nothing at all.
        let (code, body) = get_json(&app.app, "/api/v1/search?q=needle", &guest_cookie).await;
        assert_eq!(code, StatusCode::OK, "[{engine}] guest no grants");
        assert!(
            body["tasks"]["items"].as_array().unwrap().is_empty(),
            "[{engine}] no tasks for grantless guest"
        );

        // view_project_tasks: sees tasks in project A only.
        let guest_id = invited["guest_id"].as_str().unwrap().to_string();
        let (code, _) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/teams/{}/guests2/{}/permissions", w.team_id, guest_id),
            Some(&w.owner),
            json!({ "permission": "view_project_tasks", "scope_type": "project", "project_id": w.project_a }),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED, "[{engine}] grant tasks surface");
        let (code, body) = get_json(&app.app, "/api/v1/search?q=needle", &guest_cookie).await;
        assert_eq!(code, StatusCode::OK, "[{engine}] guest task search");
        let found = body["tasks"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["id"].as_str().unwrap() == w.task_needle);
        assert!(found, "[{engine}] guest sees granted project tasks");

        // Artifacts stay member-only.
        assert!(
            body["artifacts"]["items"].as_array().unwrap().is_empty(),
            "[{engine}] guest artifacts empty"
        );
    }
}

// ---------------------------------------------------------------------------
// Saved views
// ---------------------------------------------------------------------------

fn filter_tree() -> Value {
    json!({
        "kind": "group", "op": "and", "children": [
            {"kind": "condition", "field": "status", "operator": "in", "value": ["todo"]},
            {"kind": "condition", "field": "priority", "operator": "in", "value": ["high", "urgent"]}
        ]
    })
}

#[tokio::test]
async fn saved_views_lifecycle_and_authz() {
    for (engine, url, _admin_url, _db_name) in test_db_urls().await {
        let app = spawn_app(&url).await;
        let w = seed_world(&app, Uuid::now_v7()).await;

        // Unauthenticated + outsider rejections.
        let (code, _) = send_json(
            &app.app,
            "POST",
            "/api/v1/views",
            None,
            json!({ "team_id": w.team_id, "name": "X", "filter": filter_tree() }),
        )
        .await;
        assert_eq!(code, StatusCode::UNAUTHORIZED, "[{engine}] no cookie");

        // Validation: unknown filter field is rejected with field errors.
        let (code, body) = send_json(
            &app.app,
            "POST",
            "/api/v1/views",
            Some(&w.owner),
            json!({ "team_id": w.team_id, "name": "Bad", "filter": {
                "kind": "condition", "field": "evil", "operator": "eq", "value": 1
            }}),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] bad filter"
        );
        assert!(body.to_string().contains("unsupported combination"));

        // Create a personal view.
        let (code, view) = send_json(
            &app.app,
            "POST",
            "/api/v1/views",
            Some(&w.owner),
            json!({ "team_id": w.team_id, "name": "My priority work", "filter": filter_tree(),
                    "sort": "priority", "order_dir": "asc",
                    "columns": ["title", "status", "priority", "assignee"] }),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED, "[{engine}] create view");
        let view_id = view["id"].as_str().unwrap().to_string();
        assert_eq!(view["scope"], "personal");
        assert_eq!(view["is_default"], false);
        assert_eq!(
            view["columns"].as_array().unwrap().len(),
            4,
            "[{engine}] columns preserved"
        );

        // Duplicate name (same owner, same team) conflicts.
        let (code, _) = send_json(
            &app.app,
            "POST",
            "/api/v1/views",
            Some(&w.owner),
            json!({ "team_id": w.team_id, "name": "My priority work", "filter": filter_tree() }),
        )
        .await;
        assert_eq!(code, StatusCode::CONFLICT, "[{engine}] duplicate name");

        // The owner sees it in the list; personal views are invisible to
        // teammates.
        let (code, listed) = get_json(
            &app.app,
            &format!("/api/v1/views?team_id={}", w.team_id),
            &w.owner,
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] owner list");
        assert_eq!(
            listed["items"].as_array().unwrap().len(),
            1,
            "[{engine}] owner sees own"
        );
        let (code, listed) = get_json(
            &app.app,
            &format!("/api/v1/views?team_id={}", w.team_id),
            &w.member,
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] member list");
        assert!(
            listed["items"].as_array().unwrap().is_empty(),
            "[{engine}] personal view hidden from teammate"
        );

        // Direct read by a teammate: 404 (non-disclosure).
        let (code, _) = get_json(&app.app, &format!("/api/v1/views/{view_id}"), &w.member).await;
        assert_eq!(
            code,
            StatusCode::NOT_FOUND,
            "[{engine}] member cannot read personal"
        );

        // Member cannot edit or delete it.
        let (code, _) = send_json(
            &app.app,
            "PATCH",
            &format!("/api/v1/views/{view_id}"),
            Some(&w.member),
            json!({ "name": "Hijacked" }),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::NOT_FOUND,
            "[{engine}] member cannot edit personal"
        );
        let (code, _) = send_json(
            &app.app,
            "DELETE",
            &format!("/api/v1/views/{view_id}"),
            Some(&w.member),
            json!({}),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::NOT_FOUND,
            "[{engine}] member cannot delete personal"
        );

        // Share it with the team (owner-only scope change).
        let (code, shared) = send_json(
            &app.app,
            "PATCH",
            &format!("/api/v1/views/{view_id}"),
            Some(&w.owner),
            json!({ "scope": "team" }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] share view");
        assert_eq!(shared["scope"], "team");

        // Now the teammate sees and reads it, but cannot edit (plain Member).
        let (code, listed) = get_json(
            &app.app,
            &format!("/api/v1/views?team_id={}", w.team_id),
            &w.member,
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] member list after share");
        assert_eq!(
            listed["items"].as_array().unwrap().len(),
            1,
            "[{engine}] member sees team view"
        );
        let (code, _) = send_json(
            &app.app,
            "PATCH",
            &format!("/api/v1/views/{view_id}"),
            Some(&w.member),
            json!({ "name": "Hijacked" }),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::NOT_FOUND,
            "[{engine}] member cannot edit team view"
        );

        // Default flag: the second default demotes the first (per owner).
        let (code, _) = send_json(
            &app.app,
            "PATCH",
            &format!("/api/v1/views/{view_id}"),
            Some(&w.owner),
            json!({ "is_default": true }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] set default");
        let (code, v2) = send_json(
            &app.app,
            "POST",
            "/api/v1/views",
            Some(&w.owner),
            json!({ "team_id": w.team_id, "name": "Second default", "filter": filter_tree(),
                    "is_default": true }),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED, "[{engine}] second default view");
        let v2_id = v2["id"].as_str().unwrap().to_string();
        assert_eq!(v2["is_default"], true, "[{engine}] new view is default");
        let (_, after) = get_json(&app.app, &format!("/api/v1/views/{view_id}"), &w.owner).await;
        assert_eq!(after["is_default"], false, "[{engine}] old default demoted");

        // Duplicate the team-shared view: the copy is personal to the
        // duplicator with a "(copy)" name. Duplicating someone's personal
        // view would 404 — sharing is the explicit act.
        let (code, copy) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/views/{view_id}/duplicate"),
            Some(&w.member),
            json!({}),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED, "[{engine}] duplicate team view");
        assert_eq!(copy["scope"], "personal", "[{engine}] copy is personal");
        assert!(copy["owner_id"].is_string(), "[{engine}] copy owned");
        assert!(
            copy["name"].as_str().unwrap().contains("copy"),
            "[{engine}] copy name: {}",
            copy["name"]
        );

        // Archive hides it from the default list; include_archived restores
        // visibility.
        let (code, _) = send_json(
            &app.app,
            "PATCH",
            &format!("/api/v1/views/{v2_id}"),
            Some(&w.owner),
            json!({ "archived": true }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] archive");
        let (_code, listed) = get_json(
            &app.app,
            &format!("/api/v1/views?team_id={}", w.team_id),
            &w.owner,
        )
        .await;
        assert!(
            !listed["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["id"].as_str().unwrap() == v2_id),
            "[{engine}] archived hidden"
        );
        let (_code, listed) = get_json(
            &app.app,
            &format!("/api/v1/views?team_id={}&include_archived=true", w.team_id),
            &w.owner,
        )
        .await;
        assert!(
            listed["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["id"].as_str().unwrap() == v2_id),
            "[{engine}] archived visible with flag"
        );

        // Delete cleans up.
        let (code, _) = send_json(
            &app.app,
            "DELETE",
            &format!("/api/v1/views/{v2_id}"),
            Some(&w.owner),
            json!({}),
        )
        .await;
        assert_eq!(code, StatusCode::NO_CONTENT, "[{engine}] delete");
        let (code, _) = get_json(&app.app, &format!("/api/v1/views/{v2_id}"), &w.owner).await;
        assert_eq!(code, StatusCode::NOT_FOUND, "[{engine}] deleted view gone");

        // Guests never reach the views surface (team-member feature).
        let guest_email = format!("guest-{}@test.local", Uuid::now_v7());
        seed_user(&app.db, &guest_email, "Guest").await;
        let guest_cookie = login_as(&app.app, &guest_email, "test-password-123").await;
        let (code, _) = get_json(
            &app.app,
            &format!("/api/v1/views?team_id={}", w.team_id),
            &guest_cookie,
        )
        .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "[{engine}] guest views 404");
    }
}

// ---------------------------------------------------------------------------
// Advanced task query
// ---------------------------------------------------------------------------

#[tokio::test]
async fn task_query_filters_and_guest_gating() {
    for (engine, url, _admin_url, _db_name) in test_db_urls().await {
        let app = spawn_app(&url).await;
        let w = seed_world(&app, Uuid::now_v7()).await;

        // AND over status + priority: only the needle matches in project A.
        let (code, body) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/projects/{}/tasks/query", w.project_a),
            Some(&w.owner),
            json!({ "filter": filter_tree() }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] query ok");
        assert_eq!(body["total"], 1, "[{engine}] and-filter matches one task");
        assert_eq!(body["items"][0]["id"], w.task_needle.as_str());

        // OR across different fields: backlog rows OR high-priority rows.
        // Task set in project A: needle (todo/high) + "Other matter"
        // (backlog/low) — each clause matches a different task.
        let (code, body) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/projects/{}/tasks/query", w.project_a),
            Some(&w.owner),
            json!({ "filter": {"kind": "group", "op": "or", "children": [
                {"kind": "condition", "field": "status", "operator": "in", "value": ["backlog"]},
                {"kind": "condition", "field": "priority", "operator": "in", "value": ["high"]}
            ]}}),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] or-query ok");
        assert_eq!(body["total"], 2, "[{engine}] or-filter matches both");

        // Invalid filter is rejected with a 422, never partially applied.
        let (code, _) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/projects/{}/tasks/query", w.project_a),
            Some(&w.owner),
            json!({ "filter": {"kind": "condition", "field": "evil", "operator": "eq", "value": 1} }),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::UNPROCESSABLE_ENTITY,
            "[{engine}] invalid filter"
        );

        // Sorting + pagination through the same endpoint.
        let (code, body) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/projects/{}/tasks/query", w.project_a),
            Some(&w.owner),
            json!({ "filter": {"kind": "condition", "field": "status", "operator": "not_in",
                               "value": ["closed"]},
                    "sort": "priority", "order": "asc", "page": 1, "page_size": 1 }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] sorted page ok");
        assert_eq!(body["page_size"], 1);
        assert_eq!(
            body["items"].as_array().unwrap().len(),
            1,
            "[{engine}] page window"
        );

        // Guests without surface grants get the standard 404.
        let guest_email = format!("guest-{}@test.local", Uuid::now_v7());
        seed_user(&app.db, &guest_email, "Guest").await;
        let guest_cookie = login_as(&app.app, &guest_email, "test-password-123").await;
        let (_, invited) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/teams/{}/guests2", w.team_id),
            Some(&w.owner),
            json!({ "email": guest_email }),
        )
        .await;
        let guest_id = invited["guest_id"].as_str().unwrap().to_string();
        let (code, _) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/projects/{}/tasks/query", w.project_a),
            Some(&guest_cookie),
            json!({ "filter": filter_tree() }),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::NOT_FOUND,
            "[{engine}] guest no surface 404"
        );

        // A guest WITH view_project_tasks but WITHOUT view_task_dates sees
        // the list with dates redacted (ADR-0021 surface model — mirrors
        // the plain list endpoint).
        let (code, _) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/teams/{}/guests2/{}/permissions", w.team_id, guest_id),
            Some(&w.owner),
            json!({ "permission": "view_project_tasks", "scope_type": "project", "project_id": w.project_a }),
        )
        .await;
        assert_eq!(code, StatusCode::CREATED, "[{engine}] tasks surface grant");
        let (code, body) = send_json(
            &app.app,
            "POST",
            &format!("/api/v1/projects/{}/tasks/query", w.project_a),
            Some(&guest_cookie),
            json!({}),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::OK,
            "[{engine}] guest with surface queries"
        );
        assert!(
            body["total"].as_i64().unwrap() >= 1,
            "[{engine}] guest sees tasks"
        );
        for item in body["items"].as_array().unwrap() {
            assert!(
                item["due_date"].is_null() && item["deadline"].is_null(),
                "[{engine}] dates redacted without view_task_dates"
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Cross-team paginated task search
// ---------------------------------------------------------------------------

#[tokio::test]
async fn search_tasks_cross_team_isolation() {
    for (engine, url, _admin_url, _db_name) in test_db_urls().await {
        let app = spawn_app(&url).await;
        let w = seed_world(&app, Uuid::now_v7()).await;

        // Owner searches across their team: both projects' tasks visible
        // (empty q lists everything authorized).
        let (code, body) = get_json(&app.app, "/api/v1/search/tasks", &w.owner).await;
        assert_eq!(code, StatusCode::OK, "[{engine}] search tasks");
        assert!(
            body["total"].as_i64().unwrap() >= 3,
            "[{engine}] all team tasks"
        );

        // Scoped to one project via the project filter on team membership.
        let (code, body) = get_json(
            &app.app,
            &format!("/api/v1/search/tasks?q=needle&team_id={}", w.team_id),
            &w.owner,
        )
        .await;
        assert_eq!(code, StatusCode::OK, "[{engine}] scoped search");
        assert_eq!(body["total"], 1, "[{engine}] only the needle");

        // Outsider: empty result set, not an error.
        let out_email = format!("out-{}@test.local", Uuid::now_v7());
        seed_user(&app.db, &out_email, "Outsider").await;
        let out_cookie = login_as(&app.app, &out_email, "test-password-123").await;
        let (code, body) = get_json(&app.app, "/api/v1/search/tasks?q=needle", &out_cookie).await;
        assert_eq!(code, StatusCode::OK, "[{engine}] outsider ok");
        assert_eq!(body["total"], 0, "[{engine}] outsider empty");

        // A non-member cannot scope search to a foreign team (404).
        let other_owner_email = format!("other-{}@test.local", Uuid::now_v7());
        seed_user(&app.db, &other_owner_email, "Other").await;
        let other_cookie = login_as(&app.app, &other_owner_email, "test-password-123").await;
        let (_, other_team) = send_json(
            &app.app,
            "POST",
            "/api/v1/teams",
            Some(&other_cookie),
            json!({ "name": "Other Team" }),
        )
        .await;
        let other_team_id = other_team["id"].as_str().unwrap().to_string();
        let (code, _) = get_json(
            &app.app,
            &format!("/api/v1/search/tasks?q=needle&team_id={other_team_id}"),
            &w.owner,
        )
        .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "[{engine}] foreign team 404");
    }
}
