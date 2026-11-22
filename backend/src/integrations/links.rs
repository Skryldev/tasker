//! Task development links (Phase 8C, Workstream 2): authorized, idempotent
//! relationships between Tasker tasks and development artifacts.
//!
//! Authorization model: the API layer resolves the task with
//! `tasks::require_task_access` and grants writes only to actors holding
//! `Capability::UpdateAnyTask` or who are the task's assignee/reporter
//! (mirroring the task-update rules). Tenants are enforced twice — the link
//! row carries the task's `team_id`, and the referenced artifact must belong
//! to an integration in the same team (composite-isolated storage).

use serde_json::json;
use sqlx::Row;

use crate::db::{Args, Conn};
use crate::error::AppError;
use crate::integrations::webhook::is_unique_violation;
use crate::util;

/// One development link with its resolved artifact summary.
#[derive(Debug, Clone)]
pub struct DevelopmentLink {
    pub id: String,
    pub artifact_type: String,
    pub artifact_row_id: String,
    pub integration_id: String,
    pub linked_by: Option<String>,
    pub created_at: i64,
    pub summary: serde_json::Value,
}

/// Validate that the artifact exists within the named integration and that
/// the integration belongs to the task's team. Returns the integration id
/// on success.
async fn validate_artifact(
    conn: &mut Conn<'_>,
    team_id: &str,
    integration_id: &str,
    artifact_type: &str,
    artifact_row_id: &str,
) -> Result<(), AppError> {
    // The integration must exist in the task's team.
    let mut args = Args::new();
    args.s(integration_id).s(team_id);
    let integration = conn
        .fetch_optional(
            "SELECT id FROM integrations WHERE id = ? AND team_id = ?",
            args,
        )
        .await?;
    if integration.is_none() {
        return Err(AppError::NotFound("integration not found"));
    }
    // The artifact row must exist under that integration's repositories.
    let (table, _alias) = match artifact_type {
        "pull_request" => ("integration_pull_requests", "p"),
        "workflow_run" => ("integration_workflow_runs", "w"),
        "release" => ("integration_releases", "rel"),
        _ => {
            return Err(AppError::Validation(vec![crate::error::FieldError::new(
                "artifact_type",
                format!("unknown artifact type `{artifact_type}`"),
            )]));
        }
    };
    let mut args = Args::new();
    args.s(artifact_row_id).s(integration_id);
    let found = conn
        .fetch_optional(
            &format!(
                "SELECT a.id FROM {table} a \
                         JOIN integration_repositories r ON r.id = a.repository_row_id \
                         WHERE a.id = ? AND r.integration_id = ?"
            ),
            args,
        )
        .await?;
    if found.is_none() {
        return Err(AppError::NotFound("artifact not found"));
    }
    Ok(())
}

/// Create a development link. Idempotent: an existing identical link
/// returns `Ok((link_id, false))`. The artifact's existence inside the
/// task's team is validated first — a cross-team link is unrepresentable.
pub async fn create_link(
    conn: &mut Conn<'_>,
    task_id: &str,
    team_id: &str,
    integration_id: &str,
    artifact_type: &str,
    artifact_row_id: &str,
    linked_by: &str,
) -> Result<(String, bool), AppError> {
    validate_artifact(
        conn,
        team_id,
        integration_id,
        artifact_type,
        artifact_row_id,
    )
    .await?;
    let link_id = util::new_id();
    let mut args = Args::new();
    args.s(&link_id)
        .s(task_id)
        .s(team_id)
        .s(integration_id)
        .s(artifact_type)
        .s(artifact_row_id)
        .s(linked_by)
        .i(util::now_ms());
    match conn
        .execute(
            "INSERT INTO task_development_links (id, task_id, team_id, integration_id, \
                     artifact_type, artifact_row_id, linked_by, created_at) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            args,
        )
        .await
    {
        Ok(_) => Ok((link_id, true)),
        Err(err) if is_unique_violation(&err) => {
            // Idempotent replay: return the existing link.
            let mut args = Args::new();
            args.s(task_id).s(artifact_type).s(artifact_row_id);
            let existing = conn
                .fetch_optional(
                    "SELECT id FROM task_development_links \
                             WHERE task_id = ? AND artifact_type = ? AND artifact_row_id = ?",
                    args,
                )
                .await?
                .ok_or_else(|| AppError::internal("duplicate link vanished"))?;
            Ok((existing.try_get::<String, _>("id")?, false))
        }
        Err(err) => Err(err),
    }
}

/// Remove one link (guarded by the task).
pub async fn delete_link(
    conn: &mut Conn<'_>,
    task_id: &str,
    link_id: &str,
) -> Result<bool, AppError> {
    let mut args = Args::new();
    args.s(link_id).s(task_id);
    let affected = conn
        .execute(
            "DELETE FROM task_development_links WHERE id = ? AND task_id = ?",
            args,
        )
        .await?;
    Ok(affected > 0)
}

/// List a task's development links with resolved artifact summaries.
/// Three grouped queries (no N+1): links, then PR/run/release summaries for
/// the referenced rows.
pub async fn list_links(
    conn: &mut Conn<'_>,
    task_id: &str,
) -> Result<Vec<DevelopmentLink>, AppError> {
    let mut args = Args::new();
    args.s(task_id);
    let link_rows = conn
        .fetch_all(
            "SELECT id, artifact_type, artifact_row_id, integration_id, linked_by, created_at \
                     FROM task_development_links WHERE task_id = ? ORDER BY created_at, id",
            args,
        )
        .await?;
    let mut links = Vec::new();
    let mut pr_ids: Vec<String> = Vec::new();
    let mut run_ids: Vec<String> = Vec::new();
    let mut release_ids: Vec<String> = Vec::new();
    for row in &link_rows {
        let artifact_type: String = row.try_get("artifact_type")?;
        let artifact_row_id: String = row.try_get("artifact_row_id")?;
        match artifact_type.as_str() {
            "pull_request" => pr_ids.push(artifact_row_id.clone()),
            "workflow_run" => run_ids.push(artifact_row_id.clone()),
            "release" => release_ids.push(artifact_row_id.clone()),
            _ => {}
        }
        links.push(DevelopmentLink {
            id: row.try_get("id")?,
            artifact_type,
            artifact_row_id,
            integration_id: row.try_get("integration_id")?,
            linked_by: row.try_get("linked_by")?,
            created_at: row.try_get("created_at")?,
            summary: json!({}),
        });
    }
    // Grouped summaries: one query per artifact type.
    let mut pr_summaries: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    if !pr_ids.is_empty() {
        let placeholders = vec!["?"; pr_ids.len()].join(", ");
        let mut args = Args::new();
        for id in &pr_ids {
            args.s(id.clone());
        }
        let rows = conn
            .fetch_all(
                &format!(
                    "SELECT p.id, p.number, p.title, p.state, p.is_merged, p.head_sha, \
                                    p.html_url, r.full_name AS repository \
                             FROM integration_pull_requests p \
                             JOIN integration_repositories r ON r.id = p.repository_row_id \
                             WHERE p.id IN ({placeholders})"
                ),
                args,
            )
            .await?;
        for row in rows {
            let id: String = row.try_get("id")?;
            pr_summaries.insert(
                id.clone(),
                json!({
                    "number": row.try_get::<i64, _>("number")?,
                    "title": row.try_get::<Option<String>, _>("title")?,
                    "state": row.try_get::<String, _>("state")?,
                    "is_merged": row.try_get::<i64, _>("is_merged")? != 0,
                    "head_sha": row.try_get::<Option<String>, _>("head_sha")?,
                    "html_url": row.try_get::<Option<String>, _>("html_url")?,
                    "repository": row.try_get::<String, _>("repository")?,
                }),
            );
        }
    }
    let mut run_summaries: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    if !run_ids.is_empty() {
        let placeholders = vec!["?"; run_ids.len()].join(", ");
        let mut args = Args::new();
        for id in &run_ids {
            args.s(id.clone());
        }
        let rows = conn
            .fetch_all(
                &format!(
                    "SELECT w.id, w.external_run_id, w.run_attempt, w.workflow_name, w.branch, \
                                    w.status, w.conclusion, w.head_sha, r.full_name AS repository \
                             FROM integration_workflow_runs w \
                             JOIN integration_repositories r ON r.id = w.repository_row_id \
                             WHERE w.id IN ({placeholders})"
                ),
                args,
            )
            .await?;
        for row in rows {
            let id: String = row.try_get("id")?;
            run_summaries.insert(
                id.clone(),
                json!({
                    "external_run_id": row.try_get::<String, _>("external_run_id")?,
                    "run_attempt": row.try_get::<i64, _>("run_attempt")?,
                    "workflow_name": row.try_get::<Option<String>, _>("workflow_name")?,
                    "branch": row.try_get::<Option<String>, _>("branch")?,
                    "status": row.try_get::<String, _>("status")?,
                    "conclusion": row.try_get::<Option<String>, _>("conclusion")?,
                    "head_sha": row.try_get::<Option<String>, _>("head_sha")?,
                    "repository": row.try_get::<String, _>("repository")?,
                }),
            );
        }
    }
    let mut release_summaries: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    if !release_ids.is_empty() {
        let placeholders = vec!["?"; release_ids.len()].join(", ");
        let mut args = Args::new();
        for id in &release_ids {
            args.s(id.clone());
        }
        let rows = conn
            .fetch_all(
                &format!(
                    "SELECT rel.id, rel.tag_name, rel.name, rel.is_prerelease, rel.html_url, \
                                    r.full_name AS repository \
                             FROM integration_releases rel \
                             JOIN integration_repositories r ON r.id = rel.repository_row_id \
                             WHERE rel.id IN ({placeholders})"
                ),
                args,
            )
            .await?;
        for row in rows {
            let id: String = row.try_get("id")?;
            release_summaries.insert(
                id.clone(),
                json!({
                    "tag_name": row.try_get::<Option<String>, _>("tag_name")?,
                    "name": row.try_get::<Option<String>, _>("name")?,
                    "is_prerelease": row.try_get::<i64, _>("is_prerelease")? != 0,
                    "html_url": row.try_get::<Option<String>, _>("html_url")?,
                    "repository": row.try_get::<String, _>("repository")?,
                }),
            );
        }
    }
    for link in &mut links {
        let summary = match link.artifact_type.as_str() {
            "pull_request" => pr_summaries.get(&link.artifact_row_id).cloned(),
            "workflow_run" => run_summaries.get(&link.artifact_row_id).cloned(),
            "release" => release_summaries.get(&link.artifact_row_id).cloned(),
            _ => None,
        };
        link.summary = summary.unwrap_or_else(|| json!({}));
    }
    Ok(links)
}
