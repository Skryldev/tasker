//! GitHub REST API client boundary (Phase 8C, Workstream 2).
//!
//! Transport-only: typed request/response models, explicit timeouts, bounded
//! retries with jitter, rate-limit awareness (`X-RateLimit-*`, `Retry-After`),
//! and explicit error classification. Domain logic lives in the adapter and
//! the sync/artifact layers — nothing here mutates Tasker state.
//!
//! `base_url` is injectable: the test suite points it at an in-process mock
//! server, so no test requires live GitHub credentials.

use serde::Deserialize;
use std::time::Duration;

/// How an API call failed. Classification drives the caller's behavior:
/// `AuthInvalid` refreshes the installation token, `RateLimited` waits,
/// `NotFound` and `Validation` never retry, `Transient` is bounded-retried.
#[derive(Debug, Clone)]
pub enum GitHubApiError {
    /// 401/403 without a rate-limit context: the token (or the app
    /// installation) is no longer valid.
    AuthInvalid,
    /// 403/429 with rate-limit headers, or an explicit `Retry-After`.
    RateLimited { retry_after_secs: u64 },
    /// 404: repository/run/PR does not exist (or access was removed).
    NotFound,
    /// 422 (or other 4xx): the request itself is invalid.
    Validation(String),
    /// Network/5xx: bounded retries apply.
    Transient(String),
}

impl GitHubApiError {
    /// Whether the caller should retry this error with backoff.
    #[must_use]
    pub fn retryable(&self) -> bool {
        matches!(self, Self::Transient(_) | Self::RateLimited { .. })
    }
}

/// A repository as returned by the installation listing / repo detail.
#[derive(Debug, Clone, Deserialize)]
pub struct RepoSummary {
    pub id: i64,
    pub name: String,
    pub full_name: String,
    pub owner: Owner,
    #[serde(rename = "default_branch")]
    pub default_branch: Option<String>,
    #[serde(rename = "private")]
    pub is_private: bool,
    #[serde(rename = "archived")]
    pub is_archived: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Owner {
    pub login: String,
}

/// The installation repository listing page (`GET /installation/repositories`)
/// — only the consumed fields.
#[derive(Debug, Deserialize)]
pub struct InstallationRepos {
    #[serde(rename = "total_count")]
    pub total_count: i64,
    pub repositories: Vec<RepoSummary>,
}

/// A client for one GitHub App installation. Cloneable; the reqwest handle
/// shares its connection pool.
#[derive(Clone)]
pub struct GitHubApiClient {
    http: reqwest::Client,
    base_url: String,
}

impl GitHubApiClient {
    /// Default production client (api.github.com, GitHub-API-Version pinned,
    /// 15s request timeout).
    #[must_use]
    pub fn production() -> Self {
        Self::with_base_url("https://api.github.com")
    }

    #[must_use]
    pub fn with_base_url(base_url: &str) -> Self {
        // A trailing slash would double-slash the request path (404s on the
        // mock server and GitHub alike); normalize it away.
        let base_url = base_url.trim_end_matches('/').to_string();
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .user_agent("Tasker-Integration")
            .build()
            .expect("reqwest client builds with valid configuration");
        Self { http, base_url }
    }

    /// Perform one authenticated GET with bounded retries. Rate-limit and
    /// transient failures are retried at most twice with a short backoff;
    /// auth failures return immediately (the caller refreshes the token).
    async fn get_json(&self, token: &str, path: &str) -> Result<reqwest::Response, GitHubApiError> {
        let url = format!("{}{}", self.base_url, path);
        let mut attempt = 0u32;
        loop {
            let response = self
                .http
                .get(&url)
                .bearer_auth(token)
                .header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
                .timeout(Duration::from_secs(15))
                .send()
                .await;
            let response = match response {
                Ok(r) => r,
                Err(err) => {
                    if attempt < 2 {
                        attempt += 1;
                        tokio::time::sleep(Duration::from_millis(200 * u64::from(attempt))).await;
                        continue;
                    }
                    return Err(GitHubApiError::Transient(err.to_string()));
                }
            };
            let status = response.status().as_u16();
            match status {
                200 => return Ok(response),
                401 => return Err(GitHubApiError::AuthInvalid),
                403 | 429 => {
                    // A rate limit (Retry-After or the X-RateLimit headers)
                    // waits; a plain 403 with remaining quota is auth trouble.
                    let retry_after = response
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(0);
                    let remaining = response
                        .headers()
                        .get("x-ratelimit-remaining")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(1);
                    if retry_after > 0 || remaining == 0 {
                        if attempt < 2 {
                            attempt += 1;
                            let wait = retry_after.clamp(1, 30);
                            tokio::time::sleep(Duration::from_secs(wait)).await;
                            continue;
                        }
                        return Err(GitHubApiError::RateLimited {
                            retry_after_secs: retry_after.max(1),
                        });
                    }
                    return Err(GitHubApiError::AuthInvalid);
                }
                404 => return Err(GitHubApiError::NotFound),
                s if (400..500).contains(&s) => {
                    return Err(GitHubApiError::Validation(format!("HTTP {s}")));
                }
                _ => {
                    if attempt < 2 {
                        attempt += 1;
                        tokio::time::sleep(Duration::from_millis(200 * u64::from(attempt))).await;
                        continue;
                    }
                    return Err(GitHubApiError::Transient(format!("HTTP {status}")));
                }
            }
        }
    }

    /// List the installation's accessible repositories (one page). Bounded:
    /// the caller walks pages up to its own limit.
    pub async fn installation_repos_page(
        &self,
        token: &str,
        page: u32,
    ) -> Result<InstallationRepos, GitHubApiError> {
        let response = self
            .get_json(
                token,
                &format!("/installation/repositories?per_page=100&page={page}"),
            )
            .await?;
        response
            .json::<InstallationRepos>()
            .await
            .map_err(|e| GitHubApiError::Transient(format!("listing decode failed: {e}")))
    }

    /// Fetch one repository's detail (reconciliation path).
    pub async fn get_repo(
        &self,
        token: &str,
        owner: &str,
        repo: &str,
    ) -> Result<RepoSummary, GitHubApiError> {
        let response = self
            .get_json(token, &format!("/repos/{owner}/{repo}"))
            .await?;
        response
            .json::<RepoSummary>()
            .await
            .map_err(|e| GitHubApiError::Transient(format!("repo decode failed: {e}")))
    }

    /// Exchange an App JWT for an installation access token.
    pub async fn installation_access_token(
        &self,
        app_jwt: &str,
        installation_id: &str,
    ) -> Result<crate::integrations::github::app::InstallationTokenResponse, GitHubApiError> {
        let url = format!(
            "{}{}",
            self.base_url,
            format_args!("/app/installations/{installation_id}/access_tokens")
        );
        let response = self
            .http
            .post(&url)
            .bearer_auth(app_jwt)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .timeout(Duration::from_secs(15))
            .send()
            .await;
        let response = match response {
            Ok(r) => r,
            Err(err) => return Err(GitHubApiError::Transient(err.to_string())),
        };
        match response.status().as_u16() {
            201 => response
                .json()
                .await
                .map_err(|e| GitHubApiError::Transient(format!("token decode failed: {e}"))),
            401 | 403 => Err(GitHubApiError::AuthInvalid),
            404 => Err(GitHubApiError::NotFound),
            s => Err(GitHubApiError::Transient(format!("HTTP {s}"))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retryable_classification() {
        assert!(GitHubApiError::Transient("x".into()).retryable());
        assert!(
            GitHubApiError::RateLimited {
                retry_after_secs: 5
            }
            .retryable()
        );
        assert!(!GitHubApiError::NotFound.retryable());
        assert!(!GitHubApiError::AuthInvalid.retryable());
        assert!(!GitHubApiError::Validation("bad".into()).retryable());
    }

    #[test]
    fn production_client_targets_github() {
        let client = GitHubApiClient::production();
        assert!(client.base_url.starts_with("https://api.github.com"));
    }
}
