//! GitHub repository synchronization (Phase 8C, Workstream 2).
//!
//! Mint installation access tokens (JWT → access token, cached with
//! expiry-aware invalidation) and synchronize the installation's repository
//! list into the integration's repository rows: metadata updates are
//! idempotent, pagination is bounded, a page failure records a partial sync
//! without corrupting already-synchronized rows, and repositories that
//! disappeared from the installation are marked stale (never deleted —
//! history stays queryable).

use sqlx::Row;

use crate::db::{Args, Conn};
use crate::error::AppError;
use crate::integrations::github::app::{self, AppIdentity, InstallationTokenCache};
use crate::integrations::github::client::GitHubApiClient;
use crate::integrations::store;
use crate::util;

/// Mint an installation access token: cache-hit when usable, otherwise sign
/// an App JWT and exchange it. Tokens never persist and never appear in
/// logs. Authentication failures invalidate the cache so the next attempt
/// starts fresh.
pub async fn mint_installation_token(
    client: &GitHubApiClient,
    identity: &AppIdentity,
    cache: &InstallationTokenCache,
    integration_id: &str,
) -> Result<String, AppError> {
    if let Some(cached) = cache.get(integration_id).await {
        return Ok(cached.token);
    }
    let app_jwt = app::sign_app_jwt(identity)?;
    let response = match client
        .installation_access_token(&app_jwt, &identity.installation_id)
        .await
    {
        Ok(response) => response,
        Err(crate::integrations::github::client::GitHubApiError::AuthInvalid) => {
            cache.invalidate(integration_id).await;
            return Err(AppError::internal(
                "GitHub App authentication was rejected: check the app identity, installation, \
                 and private key",
            ));
        }
        Err(crate::integrations::github::client::GitHubApiError::NotFound) => {
            cache.invalidate(integration_id).await;
            return Err(AppError::NotFound("GitHub App installation not found"));
        }
        Err(crate::integrations::github::client::GitHubApiError::RateLimited {
            retry_after_secs,
        }) => {
            return Err(AppError::Busy {
                retry_after_secs: retry_after_secs.max(1),
            });
        }
        Err(err) => {
            return Err(AppError::internal(format!("GitHub API error: {err:?}")));
        }
    };
    let expires_at_ms =
        app::parse_expiry_ms(&response.expires_at).unwrap_or_else(|| util::now_ms() + 3_000_000);
    let token = response.token;
    cache
        .put(
            integration_id,
            app::CachedInstallationToken {
                token: token.clone(),
                expires_at_ms,
            },
        )
        .await;
    Ok(token)
}

/// The summary of one synchronization run.
#[derive(Debug, Default, Clone)]
pub struct SyncSummary {
    pub pages: u32,
    pub total_count: Option<i64>,
    pub fetched: usize,
    pub registered: usize,
    pub updated: usize,
    pub marked_stale: usize,
    pub partial_error: Option<String>,
}

/// Synchronize the installation's repositories into the integration's
/// repository rows. Runs in the caller's transaction; a mid-pagination
/// failure marks a partial sync (already-synchronized rows keep their new
/// metadata) and reports the error — never a silent full-success.
pub async fn sync_repositories(
    conn: &mut Conn<'_>,
    client: &GitHubApiClient,
    identity: &AppIdentity,
    cache: &InstallationTokenCache,
    integration_id: &str,
) -> Result<SyncSummary, AppError> {
    let token = mint_installation_token(client, identity, cache, integration_id).await?;
    let mut summary = SyncSummary::default();
    let mut seen: Vec<String> = Vec::new();
    for page in 1..=10u32 {
        let listing = match client.installation_repos_page(&token, page).await {
            Ok(listing) => listing,
            Err(err) => {
                summary.partial_error = Some(format!("page {page}: {err:?}"));
                break;
            }
        };
        summary.pages = page;
        // Page until the declared total is covered (or an empty page arrives
        // — the safe fallback for providers that report totals unreliably).
        summary.total_count = Some(listing.total_count);
        for repo in &listing.repositories {
            summary.fetched += 1;
            seen.push(repo.id.to_string());
            let external_id = repo.id.to_string();
            let owner = crate::util::truncate(&repo.owner.login, 255);
            let default_branch = repo
                .default_branch
                .as_deref()
                .map(|b| crate::util::truncate(b, 255));
            let visibility = if repo.is_private { "private" } else { "public" };
            match store::register_repository(conn, integration_id, &external_id, &repo.full_name)
                .await
            {
                Ok(_) => summary.registered += 1,
                Err(err) => {
                    if crate::integrations::webhook::is_unique_violation(&err) {
                        summary.updated += 1;
                    } else {
                        return Err(err);
                    }
                }
            }
            update_repository_metadata(
                conn,
                integration_id,
                &external_id,
                &owner,
                default_branch.as_deref(),
                visibility,
                repo.is_archived,
            )
            .await?;
        }
        // Pagination ends when the declared total is covered, an empty page
        // arrives, or the hard page bound is hit.
        let fetched_so_far = i64::try_from(summary.fetched).unwrap_or(i64::MAX);
        if listing.repositories.is_empty() || listing.total_count <= fetched_so_far || page >= 10 {
            break;
        }
    }
    // Stale detection: locally registered repositories absent from the
    // installation listing are marked stale (kept, never deleted).
    summary.marked_stale = mark_missing_stale(conn, integration_id, &seen).await?;
    if summary.partial_error.is_none() {
        clear_sync_errors(conn, integration_id).await?;
    }
    Ok(summary)
}

/// Update one repository's synchronized metadata (resolved by external id
/// within the integration).
#[allow(clippy::too_many_arguments)]
async fn update_repository_metadata(
    conn: &mut Conn<'_>,
    integration_id: &str,
    external_repo_id: &str,
    owner: &str,
    default_branch: Option<&str>,
    visibility: &str,
    is_archived: bool,
) -> Result<(), AppError> {
    // Placeholders (7): owner, default_branch, visibility, is_archived,
    // synced_at (SET) + integration_id, external_repo_id (WHERE).
    let mut args = Args::new();
    args.s(owner)
        .opt_s(default_branch)
        .s(visibility)
        .i(i64::from(is_archived))
        .i(util::now_ms())
        .s(integration_id)
        .s(external_repo_id);
    conn.execute(
        "UPDATE integration_repositories SET owner = ?, default_branch = ?, \
         visibility = ?, is_archived = ?, synced_at = ?, sync_status = 'ok', \
         last_sync_error = NULL \
         WHERE integration_id = ? AND external_repo_id = ?",
        args,
    )
    .await?;
    Ok(())
}

/// Mark locally registered repositories absent from the listing as stale.
async fn mark_missing_stale(
    conn: &mut Conn<'_>,
    integration_id: &str,
    seen: &[String],
) -> Result<usize, AppError> {
    let mut args = Args::new();
    args.s(integration_id);
    // Mark rows whose external id is not in the (bounded) seen list. The
    // seen list never exceeds the page bound (≤1000); the NOT IN list is
    // built with dialect-portable positional placeholders.
    let placeholders = if seen.is_empty() {
        // Empty listing: everything is stale.
        String::new()
    } else {
        let ph = vec!["?"; seen.len()].join(", ");
        format!(" AND external_repo_id NOT IN ({ph})")
    };
    for id in seen {
        args.s(id);
    }
    let n = conn
        .execute(
            &format!(
                "UPDATE integration_repositories SET sync_status = 'stale' \
                 WHERE integration_id = ?{placeholders}"
            ),
            args,
        )
        .await?;
    Ok(usize::try_from(n).unwrap_or(0))
}

/// Clear per-row sync errors after a fully successful run.
async fn clear_sync_errors(conn: &mut Conn<'_>, integration_id: &str) -> Result<(), AppError> {
    let mut args = Args::new();
    args.i(util::now_ms()).s(integration_id);
    conn.execute(
        "UPDATE integration_repositories SET last_sync_error = NULL, synced_at = ? \
         WHERE integration_id = ?",
        args,
    )
    .await?;
    Ok(())
}

/// Whether the integration has a configured GitHub App identity (used by the
/// API to fail fast with a clear message before attempting a sync).
pub async fn has_app_identity(conn: &mut Conn<'_>, integration_id: &str) -> Result<bool, AppError> {
    let mut args = Args::new();
    args.s(integration_id);
    let row = conn
        .fetch_optional(
            "SELECT app_id, installation_id, app_private_key_encrypted, revoked_at \
             FROM integration_credentials WHERE integration_id = ?",
            args,
        )
        .await?;
    Ok(row.is_some_and(|r| {
        r.try_get::<Option<String>, _>("app_id")
            .ok()
            .flatten()
            .is_some()
            && r.try_get::<Option<String>, _>("installation_id")
                .ok()
                .flatten()
                .is_some()
            && r.try_get::<Option<String>, _>("app_private_key_encrypted")
                .ok()
                .flatten()
                .is_some()
            && r.try_get::<Option<i64>, _>("revoked_at")
                .ok()
                .flatten()
                .is_none()
    }))
}
