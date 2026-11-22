"""Add sync/app-config/task-link endpoints to the integrations API (one-shot)."""

import io

p = "src/integrations/api.rs"
s = io.open(p, encoding="utf-8").read()

old_routes = """        .route(
            "/teams/{team_id}/integrations/{integration_id}/deliveries/{delivery_id}/replay",
            post(replay_delivery),
        )
}"""
new_routes = """        .route(
            "/teams/{team_id}/integrations/{integration_id}/deliveries/{delivery_id}/replay",
            post(replay_delivery),
        )
        .route(
            "/teams/{team_id}/integrations/{integration_id}/app",
            post(configure_app),
        )
        .route(
            "/teams/{team_id}/integrations/{integration_id}/sync",
            post(sync_integration),
        )
        .route(
            "/tasks/{task_id}/development-links",
            get(list_task_links).post(create_task_link),
        )
        .route(
            "/tasks/{task_id}/development-links/{link_id}",
            delete(delete_task_link),
        )
}"""
assert s.count(old_routes) == 1, "routes"
s = s.replace(old_routes, new_routes)

handlers = """

// ---------------------------------------------------------------------------
// GitHub App identity + repository synchronization (Phase 8C, Workstream 2)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ConfigureAppRequest {
    pub app_id: String,
    pub installation_id: String,
    /// RSA PKCS#8 PEM. Sealed with the integration credential envelope;
    /// never returned by any API and never logged.
    pub private_key_pem: String,
}

async fn configure_app(
    State(state): State<AppState>,
    Path((team_id, integration_id)): Path<(String, String)>,
    AuthedUser { id: user, .. }: AuthedUser,
    Json(body): Json<ConfigureAppRequest>,
) -> Result<Json<serde_json::Value>, AppError> {
    let key = state.integrations.key.clone().ok_or_else(|| {
        AppError::internal(
            "integration credentials are unavailable: TASKER_INTEGRATIONS_KEY is not configured",
        )
    })?;
    if body.app_id.trim().is_empty() || body.installation_id.trim().is_empty() {
        return Err(integration_field_error(
            "app_id",
            "app_id and installation_id must not be empty".into(),
        ));
    }
    if !body.private_key_pem.contains("BEGIN") {
        return Err(integration_field_error(
            "private_key_pem",
            "private_key_pem must be a PEM-encoded private key".into(),
        ));
    }
    let mut tx = state.db.begin().await?;
    require_manage_integrations(&mut tx, &team_id, &user).await?;
    require_integration_in_team(&mut tx, &team_id, &integration_id).await?;
    super::github::app::store_app_identity(
        &mut tx,
        &integration_id,
        &key,
        body.app_id.trim(),
        body.installation_id.trim(),
        &body.private_key_pem,
    )
    .await?;
    crate::activity::record(
        &mut tx,
        &team_id,
        None,
        None,
        Some(&user),
        "github_app_configured",
        None,
        None,
        Some(&format!(
            "configured GitHub App identity (app {}, installation {})",
            body.app_id.trim(),
            body.installation_id.trim()
        )),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"status": "configured"})))
}

async fn sync_integration(
    State(state): State<AppState>,
    Path((team_id, integration_id)): Path<(String, String)>,
    AuthedUser { id: user, .. }: AuthedUser,
) -> Result<Json<serde_json::Value>, AppError> {
    let key = state.integrations.key.clone().ok_or_else(|| {
        AppError::internal(
            "integration credentials are unavailable: TASKER_INTEGRATIONS_KEY is not configured",
        )
    })?;
    let mut tx = state.db.begin().await?;
    require_manage_integrations(&mut tx, &team_id, &user).await?;
    let integration = require_integration_in_team(&mut tx, &team_id, &integration_id).await?;
    require_integration_active(&integration)?;
    if integration.provider != super::Provider::GitHub {
        return Err(AppError::Conflict(
            "repository synchronization is implemented for GitHub integrations".into(),
        ));
    }
    if !super::github::sync::has_app_identity(&mut tx, &integration_id).await? {
        return Err(AppError::Conflict(
            "configure the GitHub App identity before synchronizing".into(),
        ));
    }
    let Some(identity) = super::github::app::load_app_identity(&mut tx, &integration_id, &key)
        .await?
    else {
        return Err(AppError::Conflict(
            "the GitHub App identity could not be loaded (credential revoked?)".into(),
        ));
    };
    let client = super::github::client::GitHubApiClient::production();
    let summary = super::github::sync::sync_repositories(
        &mut tx,
        &client,
        &identity,
        &state.github_tokens(),
        &integration_id,
    )
    .await?;
    crate::activity::record(
        &mut tx,
        &team_id,
        None,
        None,
        Some(&user),
        "repositories_synced",
        None,
        None,
        Some(&format!(
            "synced {} repositories ({} new, {} updated, {} stale)",
            summary.fetched, summary.registered, summary.updated, summary.marked_stale
        )),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "pages": summary.pages,
        "fetched": summary.fetched,
        "registered": summary.registered,
        "updated": summary.updated,
        "marked_stale": summary.marked_stale,
        "partial_error": summary.partial_error,
    })))
}

// ---------------------------------------------------------------------------
// Task development links (Phase 8C, Workstream 2)
// ---------------------------------------------------------------------------

/// Resolve the task with access control, then enforce the link-write
/// authorization: `UpdateAnyTask` capability, or the task's assignee /
/// reporter (mirroring the task-update rules). Guests are read-only.
async fn require_task_link_writer(
    conn: &mut Conn<'_>,
    task_id: &str,
    user: &str,
) -> Result<crate::tasks::TaskCore, AppError> {
    let (task, actor) = crate::tasks::require_task_access(conn, task_id, user).await?;
    let authorized = actor.can(crate::authorization::Capability::UpdateAnyTask)
        || task.assignee_id.as_deref() == Some(user)
        || task.reporter_id.as_deref() == Some(user);
    if !authorized {
        return Err(AppError::Forbidden(
            "your role does not permit managing this task's development links",
        ));
    }
    Ok(task)
}

#[derive(Deserialize)]
pub struct CreateLinkRequest {
    pub integration_id: String,
    pub artifact_type: String,
    pub artifact_row_id: String,
}

async fn create_task_link(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    AuthedUser { id: user, .. }: AuthedUser,
    Json(body): Json<CreateLinkRequest>,
) -> Result<(StatusCode, Json<serde_json::Value>), AppError> {
    let mut conn = state.db.conn();
    let task = require_task_link_writer(&mut conn, &task_id, &user).await?;
    let (link_id, created) = super::links::create_link(
        &mut conn,
        &task.id,
        &task.team_id,
        &body.integration_id,
        &body.artifact_type,
        &body.artifact_row_id,
        &user,
    )
    .await?;
    Ok((
        if created {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(json!({
            "id": link_id,
            "created": created,
        })),
    ))
}

async fn delete_task_link(
    State(state): State<AppState>,
    Path((task_id, link_id)): Path<(String, String)>,
    AuthedUser { id: user, .. }: AuthedUser,
) -> Result<Json<serde_json::Value>, AppError> {
    let mut conn = state.db.conn();
    require_task_link_writer(&mut conn, &task_id, &user).await?;
    let deleted = super::links::delete_link(&mut conn, &task_id, &link_id).await?;
    if !deleted {
        return Err(AppError::NotFound("link not found"));
    }
    Ok(Json(json!({"status": "removed"})))
}

async fn list_task_links(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    AuthedUser { id: user, .. }: AuthedUser,
) -> Result<Json<serde_json::Value>, AppError> {
    let mut conn = state.db.conn();
    crate::tasks::require_task_access(&mut conn, &task_id, &user).await?;
    let links = super::links::list_links(&mut conn, &task_id).await?;
    let items: Vec<serde_json::Value> = links
        .into_iter()
        .map(|link| {
            json!({
                "id": link.id,
                "artifact_type": link.artifact_type,
                "artifact_row_id": link.artifact_row_id,
                "integration_id": link.integration_id,
                "linked_by": link.linked_by,
                "created_at": link.created_at,
                "artifact": link.summary,
            })
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}
"""
s = s.rstrip() + "\n" + handlers
io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("api handlers added")
