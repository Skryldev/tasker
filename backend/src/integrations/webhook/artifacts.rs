//! Development artifact persistence (Phase 8C, Workstream 2).
//!
//! Provider-neutral upsert model for Pull Requests, reviews, workflow runs,
//! and releases. The adapter extracts normalized upserts from webhook
//! payloads; this module resolves the repository anchor and applies them
//! with **staleness protection**: an artifact's provider-updated timestamp
//! is compared against the stored one and older deliveries never overwrite
//! newer state (webhooks are neither ordered nor exactly-once).
//!
//! All writes run inside the caller's transaction (the webhook worker's
//! processing transaction, together with the domain event and the fenced
//! delivery completion). UNIQUE constraints are the concurrency backstop.
//! Booleans persist as INTEGER 0/1 — portable decoding without casts.

use serde_json::Value;
use sqlx::Row;

use crate::db::{Args, Conn};
use crate::error::AppError;
use crate::integrations::store;
use crate::util;

/// Pull Request lifecycle state (never conflates close with merge).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullRequestState {
    Open,
    Closed,
    Merged,
}

impl PullRequestState {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Closed => "closed",
            Self::Merged => "merged",
        }
    }
}

/// Review disposition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewState {
    Approved,
    ChangesRequested,
    Commented,
    Dismissed,
    Pending,
}

impl ReviewState {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Approved => "approved",
            Self::ChangesRequested => "changes_requested",
            Self::Commented => "commented",
            Self::Dismissed => "dismissed",
            Self::Pending => "pending",
        }
    }
}

/// Workflow run execution status.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkflowRunStatus {
    Queued,
    InProgress,
    Completed,
}

impl WorkflowRunStatus {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::InProgress => "in_progress",
            Self::Completed => "completed",
        }
    }
}

/// Workflow run conclusion (present only for completed runs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkflowRunConclusion {
    Success,
    Failure,
    Cancelled,
    Neutral,
    Skipped,
    TimedOut,
    Unknown,
}

impl WorkflowRunConclusion {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Failure => "failure",
            Self::Cancelled => "cancelled",
            Self::Neutral => "neutral",
            Self::Skipped => "skipped",
            Self::TimedOut => "timed_out",
            Self::Unknown => "unknown",
        }
    }
}

/// One provider-neutral artifact upsert extracted from a webhook delivery.
#[derive(Debug, Clone)]
pub enum ArtifactUpsert {
    PullRequest {
        repo_external_id: String,
        repo_full_name: String,
        external_pr_id: String,
        number: i64,
        title: Option<String>,
        author_login: Option<String>,
        source_branch: Option<String>,
        target_branch: Option<String>,
        state: PullRequestState,
        is_merged: bool,
        is_draft: bool,
        head_sha: Option<String>,
        base_sha: Option<String>,
        html_url: Option<String>,
        provider_created_at: Option<i64>,
        provider_updated_at: Option<i64>,
        provider_merged_at: Option<i64>,
        provider_closed_at: Option<i64>,
    },
    Review {
        repo_external_id: String,
        pr_number: i64,
        external_review_id: String,
        reviewer_login: Option<String>,
        state: ReviewState,
        submitted_at: Option<i64>,
    },
    WorkflowRun {
        repo_external_id: String,
        repo_full_name: String,
        external_run_id: String,
        attempt: i64,
        workflow_name: Option<String>,
        branch: Option<String>,
        head_sha: Option<String>,
        actor_login: Option<String>,
        status: WorkflowRunStatus,
        conclusion: Option<WorkflowRunConclusion>,
        started_at: Option<i64>,
        updated_at: Option<i64>,
    },
    Release {
        repo_external_id: String,
        repo_full_name: String,
        external_release_id: String,
        tag_name: Option<String>,
        name: Option<String>,
        is_prerelease: bool,
        is_draft: bool,
        author_login: Option<String>,
        html_url: Option<String>,
        published_at: Option<i64>,
    },
}

/// Resolve (or, for authenticated webhook payloads, auto-register) the
/// repository row anchoring artifacts for `(integration, external repo id)`.
async fn resolve_repository(
    conn: &mut Conn<'_>,
    integration_id: &str,
    repo_external_id: &str,
    repo_full_name: &str,
) -> Result<Option<String>, AppError> {
    let mut args = Args::new();
    args.s(integration_id).s(repo_external_id);
    if let Some(row) = conn
        .fetch_optional(
            "SELECT id FROM integration_repositories WHERE integration_id = ? AND external_repo_id = ?",
            args,
        )
        .await?
    {
        return Ok(Some(row.try_get::<String, _>("id")?));
    }
    // Auto-register from the authenticated webhook payload: the delivery was
    // verified against the integration's credential, so the payload's
    // repository identity is trusted. Minimal identity only; management sync
    // enriches metadata.
    let registered =
        store::register_repository(conn, integration_id, repo_external_id, repo_full_name).await;
    match registered {
        Ok(id) => Ok(Some(id)),
        Err(err) => {
            // A concurrent registration won the unique constraint: re-read.
            if super::is_unique_violation(&err) {
                let mut args = Args::new();
                args.s(integration_id).s(repo_external_id);
                let row = conn
                    .fetch_optional(
                        "SELECT id FROM integration_repositories \
                         WHERE integration_id = ? AND external_repo_id = ?",
                        args,
                    )
                    .await?;
                return Ok(row.map(|r| r.try_get::<String, _>("id").unwrap_or_default()));
            }
            Err(err)
        }
    }
}

/// Apply a batch of artifact upserts. Returns the number applied (skipped
/// stale artifacts are not counted). **Must run inside the caller's
/// transaction.**
pub async fn apply_artifact_upserts(
    conn: &mut Conn<'_>,
    integration_id: &str,
    upserts: &[ArtifactUpsert],
) -> Result<usize, AppError> {
    let mut applied = 0usize;
    for upsert in upserts {
        match upsert {
            ArtifactUpsert::PullRequest {
                repo_external_id,
                repo_full_name,
                external_pr_id,
                number,
                title,
                author_login,
                source_branch,
                target_branch,
                state,
                is_merged,
                is_draft,
                head_sha,
                base_sha,
                html_url,
                provider_created_at,
                provider_updated_at,
                provider_merged_at,
                provider_closed_at,
            } => {
                let Some(repo_row) =
                    resolve_repository(conn, integration_id, repo_external_id, repo_full_name)
                        .await?
                else {
                    continue;
                };
                applied += upsert_pull_request(
                    conn,
                    &repo_row,
                    repo_external_id,
                    external_pr_id,
                    *number,
                    title.as_deref(),
                    author_login.as_deref(),
                    source_branch.as_deref(),
                    target_branch.as_deref(),
                    *state,
                    *is_merged,
                    *is_draft,
                    head_sha.as_deref(),
                    base_sha.as_deref(),
                    html_url.as_deref(),
                    *provider_created_at,
                    *provider_updated_at,
                    *provider_merged_at,
                    *provider_closed_at,
                )
                .await?;
            }
            ArtifactUpsert::Review {
                repo_external_id,
                pr_number,
                external_review_id,
                reviewer_login,
                state,
                submitted_at,
            } => {
                // Reviews anchor to the PR row; without it (out-of-order
                // delivery) the review is skipped — reconciliation recovers.
                let mut args = Args::new();
                args.s(integration_id).s(repo_external_id).i(*pr_number);
                let pr_row = conn
                    .fetch_optional(
                        "SELECT p.id FROM integration_pull_requests p \
                         JOIN integration_repositories r ON r.id = p.repository_row_id \
                         WHERE r.integration_id = ? AND r.external_repo_id = ? AND p.number = ?",
                        args,
                    )
                    .await?
                    .map(|r| r.try_get::<String, _>("id").unwrap_or_default());
                let Some(pr_row) = pr_row else {
                    continue;
                };
                applied += upsert_review(
                    conn,
                    &pr_row,
                    external_review_id,
                    reviewer_login.as_deref(),
                    *state,
                    *submitted_at,
                )
                .await?;
            }
            ArtifactUpsert::WorkflowRun {
                repo_external_id,
                repo_full_name,
                external_run_id,
                attempt,
                workflow_name,
                branch,
                head_sha,
                actor_login,
                status,
                conclusion,
                started_at,
                updated_at,
            } => {
                let Some(repo_row) =
                    resolve_repository(conn, integration_id, repo_external_id, repo_full_name)
                        .await?
                else {
                    continue;
                };
                applied += upsert_workflow_run(
                    conn,
                    &repo_row,
                    external_run_id,
                    *attempt,
                    workflow_name.as_deref(),
                    branch.as_deref(),
                    head_sha.as_deref(),
                    actor_login.as_deref(),
                    *status,
                    *conclusion,
                    *started_at,
                    *updated_at,
                )
                .await?;
            }
            ArtifactUpsert::Release {
                repo_external_id,
                repo_full_name,
                external_release_id,
                tag_name,
                name,
                is_prerelease,
                is_draft,
                author_login,
                html_url,
                published_at,
            } => {
                let Some(repo_row) =
                    resolve_repository(conn, integration_id, repo_external_id, repo_full_name)
                        .await?
                else {
                    continue;
                };
                applied += upsert_release(
                    conn,
                    &repo_row,
                    external_release_id,
                    tag_name.as_deref(),
                    name.as_deref(),
                    *is_prerelease,
                    *is_draft,
                    author_login.as_deref(),
                    html_url.as_deref(),
                    *published_at,
                )
                .await?;
            }
        }
    }
    Ok(applied)
}

/// Insert-or-update one Pull Request with staleness protection: an incoming
/// provider-updated timestamp older than the stored one is dropped.
#[allow(clippy::too_many_arguments)]
async fn upsert_pull_request(
    conn: &mut Conn<'_>,
    repo_row_id: &str,
    _repo_external_id: &str,
    external_pr_id: &str,
    number: i64,
    title: Option<&str>,
    author_login: Option<&str>,
    source_branch: Option<&str>,
    target_branch: Option<&str>,
    state: PullRequestState,
    is_merged: bool,
    is_draft: bool,
    head_sha: Option<&str>,
    base_sha: Option<&str>,
    html_url: Option<&str>,
    provider_created_at: Option<i64>,
    provider_updated_at: Option<i64>,
    provider_merged_at: Option<i64>,
    provider_closed_at: Option<i64>,
) -> Result<usize, AppError> {
    let mut args = Args::new();
    args.s(repo_row_id).i(number);
    let existing = conn
        .fetch_optional(
            "SELECT id, provider_updated_at FROM integration_pull_requests \
             WHERE repository_row_id = ? AND number = ?",
            args,
        )
        .await?;
    let now = util::now_ms();
    if let Some(row) = existing {
        let row_id: String = row.try_get("id")?;
        let stored_updated: Option<i64> = row.try_get("provider_updated_at")?;
        // Staleness protection: an older delivery never overwrites newer
        // state. Equal timestamps re-apply (idempotent, same state).
        if let (Some(stored), Some(incoming)) = (stored_updated, provider_updated_at)
            && incoming < stored
        {
            return Ok(0);
        }
        // Placeholders (15): title, author, source, target, state, merged,
        // draft, head, base, url, created, updated, merged_at, closed_at,
        // synced_at + row id (WHERE).
        let mut args = Args::new();
        args.opt_s(title)
            .opt_s(author_login)
            .opt_s(source_branch)
            .opt_s(target_branch)
            .s(state.as_str())
            .i(i64::from(is_merged))
            .i(i64::from(is_draft))
            .opt_s(head_sha)
            .opt_s(base_sha)
            .opt_s(html_url)
            .opt_i(provider_created_at)
            .opt_i(provider_updated_at)
            .opt_i(provider_merged_at)
            .opt_i(provider_closed_at)
            .i(now)
            .s(&row_id);
        conn.execute(
            "UPDATE integration_pull_requests SET title = ?, author_login = ?, \
             source_branch = ?, target_branch = ?, state = ?, is_merged = ?, \
             is_draft = ?, head_sha = ?, base_sha = ?, html_url = ?, \
             provider_created_at = ?, provider_updated_at = ?, provider_merged_at = ?, \
             provider_closed_at = ?, synced_at = ? WHERE id = ?",
            args,
        )
        .await?;
        return Ok(1);
    }
    // Fresh insert.
    let mut args = Args::new();
    args.s(util::new_id())
        .s(repo_row_id)
        .s(external_pr_id)
        .i(number)
        .opt_s(title)
        .opt_s(author_login)
        .opt_s(source_branch)
        .opt_s(target_branch)
        .s(state.as_str())
        .i(i64::from(is_merged))
        .i(i64::from(is_draft))
        .opt_s(head_sha)
        .opt_s(base_sha)
        .opt_s(html_url)
        .opt_i(provider_created_at)
        .opt_i(provider_updated_at)
        .opt_i(provider_merged_at)
        .opt_i(provider_closed_at)
        .i(now);
    conn.execute(
        "INSERT INTO integration_pull_requests (id, repository_row_id, external_pr_id, \
         number, title, author_login, source_branch, target_branch, state, is_merged, \
         is_draft, head_sha, base_sha, html_url, provider_created_at, \
         provider_updated_at, provider_merged_at, provider_closed_at, synced_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        args,
    )
    .await?;
    Ok(1)
}

/// Insert-or-update one review (idempotent per external review id).
async fn upsert_review(
    conn: &mut Conn<'_>,
    pr_row_id: &str,
    external_review_id: &str,
    reviewer_login: Option<&str>,
    state: ReviewState,
    submitted_at: Option<i64>,
) -> Result<usize, AppError> {
    let mut args = Args::new();
    args.s(pr_row_id).s(external_review_id);
    let existing = conn
        .fetch_optional(
            "SELECT id FROM integration_pull_request_reviews \
             WHERE pr_row_id = ? AND external_review_id = ?",
            args,
        )
        .await?;
    let now = util::now_ms();
    if let Some(row) = existing {
        let row_id: String = row.try_get("id")?;
        let mut args = Args::new();
        args.opt_s(reviewer_login)
            .s(state.as_str())
            .opt_i(submitted_at)
            .i(now)
            .s(&row_id);
        conn.execute(
            "UPDATE integration_pull_request_reviews SET reviewer_login = ?, state = ?, \
             submitted_at_provider = ?, synced_at = ? WHERE id = ?",
            args,
        )
        .await?;
        return Ok(1);
    }
    let mut args = Args::new();
    args.s(util::new_id())
        .s(pr_row_id)
        .s(external_review_id)
        .opt_s(reviewer_login)
        .s(state.as_str())
        .opt_i(submitted_at)
        .i(now);
    conn.execute(
        "INSERT INTO integration_pull_request_reviews (id, pr_row_id, external_review_id, \
         reviewer_login, state, submitted_at_provider, synced_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        args,
    )
    .await?;
    Ok(1)
}

/// Insert-or-update one workflow run (keyed by run id + attempt: reruns keep
/// their historical row instead of overwriting the first attempt).
#[allow(clippy::too_many_arguments)]
async fn upsert_workflow_run(
    conn: &mut Conn<'_>,
    repo_row_id: &str,
    external_run_id: &str,
    attempt: i64,
    workflow_name: Option<&str>,
    branch: Option<&str>,
    head_sha: Option<&str>,
    actor_login: Option<&str>,
    status: WorkflowRunStatus,
    conclusion: Option<WorkflowRunConclusion>,
    started_at: Option<i64>,
    updated_at: Option<i64>,
) -> Result<usize, AppError> {
    let mut args = Args::new();
    args.s(repo_row_id).s(external_run_id).i(attempt);
    let existing = conn
        .fetch_optional(
            "SELECT id, run_updated_at_provider FROM integration_workflow_runs \
             WHERE repository_row_id = ? AND external_run_id = ? AND run_attempt = ?",
            args,
        )
        .await?;
    let now = util::now_ms();
    if let Some(row) = existing {
        let row_id: String = row.try_get("id")?;
        let stored_updated: Option<i64> = row.try_get("run_updated_at_provider")?;
        if let (Some(stored), Some(incoming)) = (stored_updated, updated_at)
            && incoming < stored
        {
            return Ok(0);
        }
        let mut args = Args::new();
        args.opt_s(workflow_name)
            .opt_s(branch)
            .opt_s(head_sha)
            .opt_s(actor_login)
            .s(status.as_str())
            .opt_s(conclusion.map(|c| c.as_str().to_string()).as_deref())
            .opt_i(started_at)
            .opt_i(updated_at)
            .i(now)
            .s(&row_id);
        conn.execute(
            "UPDATE integration_workflow_runs SET workflow_name = ?, branch = ?, \
             head_sha = ?, actor_login = ?, status = ?, conclusion = ?, \
             run_started_at_provider = ?, run_updated_at_provider = ?, synced_at = ? \
             WHERE id = ?",
            args,
        )
        .await?;
        return Ok(1);
    }
    let mut args = Args::new();
    args.s(util::new_id())
        .s(repo_row_id)
        .s(external_run_id)
        .i(attempt)
        .opt_s(workflow_name)
        .opt_s(branch)
        .opt_s(head_sha)
        .opt_s(actor_login)
        .s(status.as_str())
        .opt_s(conclusion.map(|c| c.as_str().to_string()).as_deref())
        .opt_i(started_at)
        .opt_i(updated_at)
        .i(now);
    conn.execute(
        "INSERT INTO integration_workflow_runs (id, repository_row_id, external_run_id, \
         run_attempt, workflow_name, branch, head_sha, actor_login, status, conclusion, \
         run_started_at_provider, run_updated_at_provider, synced_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        args,
    )
    .await?;
    Ok(1)
}

/// Insert-or-update one release (idempotent per external release id).
#[allow(clippy::too_many_arguments)]
async fn upsert_release(
    conn: &mut Conn<'_>,
    repo_row_id: &str,
    external_release_id: &str,
    tag_name: Option<&str>,
    name: Option<&str>,
    is_prerelease: bool,
    is_draft: bool,
    author_login: Option<&str>,
    html_url: Option<&str>,
    published_at: Option<i64>,
) -> Result<usize, AppError> {
    let mut args = Args::new();
    args.s(repo_row_id).s(external_release_id);
    let existing = conn
        .fetch_optional(
            "SELECT id FROM integration_releases WHERE repository_row_id = ? AND external_release_id = ?",
            args,
        )
        .await?;
    let now = util::now_ms();
    if let Some(row) = existing {
        let row_id: String = row.try_get("id")?;
        let mut args = Args::new();
        args.opt_s(tag_name)
            .opt_s(name)
            .i(i64::from(is_prerelease))
            .i(i64::from(is_draft))
            .opt_s(author_login)
            .opt_s(html_url)
            .opt_i(published_at)
            .i(now)
            .s(&row_id);
        conn.execute(
            "UPDATE integration_releases SET tag_name = ?, name = ?, is_prerelease = ?, \
             is_draft = ?, author_login = ?, html_url = ?, published_at_provider = ?, \
             synced_at = ? WHERE id = ?",
            args,
        )
        .await?;
        return Ok(1);
    }
    let mut args = Args::new();
    args.s(util::new_id())
        .s(repo_row_id)
        .s(external_release_id)
        .opt_s(tag_name)
        .opt_s(name)
        .i(i64::from(is_prerelease))
        .i(i64::from(is_draft))
        .opt_s(author_login)
        .opt_s(html_url)
        .opt_i(published_at)
        .i(now);
    conn.execute(
        "INSERT INTO integration_releases (id, repository_row_id, external_release_id, \
         tag_name, name, is_prerelease, is_draft, author_login, html_url, \
         published_at_provider, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        args,
    )
    .await?;
    Ok(1)
}

/// Compact helper for adapters: read a bounded string field from a payload
/// node.
#[must_use]
pub fn payload_str(node: &Value, pointer: &str) -> Option<String> {
    node.pointer(pointer)
        .and_then(Value::as_str)
        .map(|s| crate::util::truncate(s, 255))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_str_truncates() {
        let v = serde_json::json!({ "a": "b".repeat(10_000) });
        let got = payload_str(&v, "/a").expect("string");
        assert_eq!(got.chars().count(), 255);
    }
}
