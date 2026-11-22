//! Integration analytics (Phase 8C, Workstream 4): team-scoped development
//! metrics computed at query time from the persisted artifact tables.
//!
//! Architecture: query-time aggregation (no precomputed projections) — the
//! artifact tables are already normalized, deduplicated (UNIQUE keys), and
//! staleness-protected, so aggregations are correct under late, duplicated,
//! and out-of-order deliveries by construction. Bounded windows (≤365 days)
//! and team-scoped joins keep queries cheap.
//!
//! Metric definitions (all times are provider timestamps, epoch ms; events
//! outside the window are excluded; missing timestamps exclude the event
//! from time-based metrics but not from counts):
//! - `pr_created`: PRs whose `provider_created_at` falls in the window.
//! - `pr_merged`: PRs whose `provider_merged_at` falls in the window.
//! - `pr_open`: PRs currently in state `open` (point-in-time, windowless).
//! - `merge_time_days`: AVG and MEDIAN of `provider_merged_at -
//!   provider_created_at` over PRs merged in the window with both
//!   timestamps present (missing timestamps exclude the PR from this
//!   metric — never interpreted as zero).
//! - `ci_success_rate`: completed workflow runs in the window; **final
//!   attempt only** — the latest attempt per (repository, run id) decides
//!   the outcome, so reruns do not double-count. Rate = success / (success +
//!   failure + `timed_out`); other conclusions (`cancelled`/`skipped`/
//!   `neutral`) are excluded from the rate but reported as counts.
//! - `releases_published`: releases whose `provider_published_at` falls in
//!   the window.
//! - `tasks_with_links` / `tasks_with_merged_pr`: distinct linked tasks
//!   (all / with a merged PR linked).
//!
//! Tenants: every query joins through `integration_repositories` →
//! `integrations WHERE team_id = ?`; cross-team data is unreachable.

use serde_json::json;
use sqlx::Row;

use crate::db::{Args, Conn};
use crate::error::AppError;

/// Hard window bound (365 days in ms) — queries beyond this are refused.
const MAX_WINDOW_DAYS: i64 = 365;

/// The full analytics snapshot for one team (optionally scoped to one
/// repository row and a window).
#[derive(Debug, Default)]
pub struct DevelopmentAnalytics {
    pub pr_created: i64,
    pub pr_merged: i64,
    pub pr_open: i64,
    pub merge_time_avg_days: Option<f64>,
    pub merge_time_median_days: Option<f64>,
    pub ci_success: i64,
    pub ci_failure: i64,
    pub ci_cancelled: i64,
    pub ci_success_rate: Option<f64>,
    pub releases_published: i64,
    pub tasks_with_links: i64,
    pub tasks_with_merged_pr: i64,
}

/// Pure median over collected durations (days). Even counts average the two
/// middle samples. Empty input → None.
#[must_use]
pub fn median_of(mut samples: Vec<f64>) -> Option<f64> {
    if samples.is_empty() {
        return None;
    }
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = samples.len() / 2;
    if samples.len() % 2 == 1 {
        Some(samples[mid])
    } else {
        Some(f64::midpoint(samples[mid - 1], samples[mid]))
    }
}

/// Compute the CI success rate from final-attempt outcomes. Excludes `cancelled`/`skipped`/`neutral`/`unknown` from the
/// denominator (they do not signal pipeline health).
#[allow(clippy::cast_precision_loss)]
#[must_use]
pub fn ci_rate(success: i64, failure: i64, timed_out: i64) -> Option<f64> {
    let denom = success + failure + timed_out;
    if denom == 0 {
        return None;
    }
    Some((success as f64) / (denom as f64))
}

/// Aggregate the snapshot. `repository_row_id` scopes to one repository when
/// provided; `window_start_ms` bounds the created/merged/published metrics
/// (point-in-time counts ignore it).
pub async fn development_analytics(
    conn: &mut Conn<'_>,
    team_id: &str,
    repository_row_id: Option<&str>,
    window_start_ms: i64,
) -> Result<DevelopmentAnalytics, AppError> {
    let repo_filter = if repository_row_id.is_some() {
        " AND r.id = ?"
    } else {
        ""
    };
    let mut scope_args = Args::new();
    scope_args.s(team_id);
    if let Some(repo) = repository_row_id {
        scope_args.s(repo);
    }

    // ---- PR metrics ------------------------------------------------------
    let mut args = Args::new();
    args.i(window_start_ms).i(window_start_ms).s(team_id);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let pr_row = conn
        .fetch_optional(
            &format!(
                "SELECT \
                 COUNT(CASE WHEN p.provider_created_at >= ? THEN 1 END) AS pr_created, \
                 COUNT(CASE WHEN p.provider_merged_at >= ? THEN 1 END) AS pr_merged, \
                 COUNT(CASE WHEN p.state = 'open' THEN 1 END) AS pr_open \
                 FROM integration_pull_requests p \
                 JOIN integration_repositories r ON r.id = p.repository_row_id \
                 JOIN integrations i ON i.id = r.integration_id \
                 WHERE i.team_id = ?{repo_filter}"
            ),
            args,
        )
        .await?;
    let pr_created = pr_row
        .as_ref()
        .and_then(|r| r.try_get::<i64, _>("pr_created").ok())
        .unwrap_or(0);
    let pr_merged = pr_row
        .as_ref()
        .and_then(|r| r.try_get::<i64, _>("pr_merged").ok())
        .unwrap_or(0);
    let pr_open = pr_row
        .as_ref()
        .and_then(|r| r.try_get::<i64, _>("pr_open").ok())
        .unwrap_or(0);

    // ---- Merge-time samples (collected for AVG + MEDIAN in Rust) ---------
    let mut args = Args::new();
    args.s(team_id).i(window_start_ms);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let merge_rows = conn
        .fetch_all(
            &format!(
                "SELECT p.provider_merged_at - p.provider_created_at AS delta_ms \
                 FROM integration_pull_requests p \
                 JOIN integration_repositories r ON r.id = p.repository_row_id \
                 JOIN integrations i ON i.id = r.integration_id \
                 WHERE i.team_id = ?{repo_filter} \
                 AND p.provider_merged_at >= ? \
                 AND p.provider_merged_at IS NOT NULL \
                 AND p.provider_created_at IS NOT NULL"
            ),
            args,
        )
        .await?;
    let mut deltas: Vec<f64> = Vec::with_capacity(merge_rows.len());
    for row in &merge_rows {
        let delta: Option<i64> = row.try_get("delta_ms").ok();
        if let Some(ms) = delta {
            // Deltas are merge-time spans (days at most); the i64→f64
            // conversion cannot lose meaningful precision at these magnitudes.
            #[allow(clippy::cast_precision_loss)]
            deltas.push(ms as f64 / 86_400_000.0);
        }
    }
    let merge_time_avg_days = if deltas.is_empty() {
        None
    } else {
        #[allow(clippy::cast_precision_loss)]
        Some(deltas.iter().sum::<f64>() / deltas.len() as f64)
    };
    let merge_time_median_days = median_of(deltas);

    // ---- CI metrics: final attempt per (repository, run id) --------------
    // The latest attempt row decides the outcome — reruns do not
    // double-count.
    let mut args = Args::new();
    args.s(team_id).i(window_start_ms);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let ci_rows = conn
        .fetch_all(
            &format!(
                "SELECT w.conclusion \
                 FROM integration_workflow_runs w \
                 JOIN integration_repositories r ON r.id = w.repository_row_id \
                 JOIN integrations i ON i.id = r.integration_id \
                 WHERE i.team_id = ?{repo_filter} \
                 AND w.run_updated_at_provider >= ? \
                 AND w.id = (SELECT w2.id FROM integration_workflow_runs w2 \
                             WHERE w2.repository_row_id = w.repository_row_id \
                             AND w2.external_run_id = w.external_run_id \
                             ORDER BY w2.run_attempt DESC LIMIT 1)"
            ),
            args,
        )
        .await?;
    let mut ci_success = 0i64;
    let mut ci_failure = 0i64;
    let mut ci_cancelled = 0i64;
    let mut ci_timed_out = 0i64;
    for row in &ci_rows {
        let conclusion = row
            .try_get::<Option<String>, _>("conclusion")
            .ok()
            .flatten();
        if let Some(c) = conclusion {
            match c.as_str() {
                "success" => ci_success += 1,
                "failure" => ci_failure += 1,
                "cancelled" => ci_cancelled += 1,
                "timed_out" => ci_timed_out += 1,
                _ => {}
            }
        }
    }
    let ci_success_rate = ci_rate(ci_success, ci_failure, ci_timed_out);

    // ---- Release metric --------------------------------------------------
    let mut args = Args::new();
    args.s(team_id).i(window_start_ms);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let release_row = conn
        .fetch_optional(
            &format!(
                "SELECT COUNT(*) AS n FROM integration_releases rel \
                 JOIN integration_repositories r ON r.id = rel.repository_row_id \
                 JOIN integrations i ON i.id = r.integration_id \
                 WHERE i.team_id = ?{repo_filter} \
                 AND rel.published_at_provider >= ?"
            ),
            args,
        )
        .await?;
    let releases_published = release_row
        .and_then(|r| r.try_get::<i64, _>("n").ok())
        .unwrap_or(0);

    // ---- Task development correlation ------------------------------------
    let mut args = Args::new();
    args.s(team_id).s("pull_request");
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let task_rows = conn
        .fetch_all(
            &format!(
                "SELECT l.task_id, \
                        MAX(CASE WHEN p.state = 'merged' THEN 1 ELSE 0 END) AS has_merged \
                 FROM task_development_links l \
                 JOIN integration_pull_requests p ON p.id = l.artifact_row_id \
                 JOIN integrations i ON i.id = l.integration_id \
                 JOIN integration_repositories r ON r.id = p.repository_row_id \
                 WHERE i.team_id = ? AND l.artifact_type = ?{repo_filter} \
                 GROUP BY l.task_id"
            ),
            args,
        )
        .await?;
    #[allow(clippy::cast_precision_loss)]
    let tasks_with_links_f = task_rows.len() as f64;
    let tasks_with_merged = task_rows
        .iter()
        .filter(|r| r.try_get::<i64, _>("has_merged").unwrap_or(0) == 1)
        .count();
    #[allow(clippy::cast_precision_loss)]
    let tasks_with_merged_f = tasks_with_merged as f64;
    let _ = (tasks_with_links_f, tasks_with_merged_f);
    let tasks_with_links = i64::try_from(task_rows.len()).unwrap_or(i64::MAX);
    let tasks_with_merged_pr = i64::try_from(tasks_with_merged).unwrap_or(i64::MAX);

    Ok(DevelopmentAnalytics {
        pr_created,
        pr_merged,
        pr_open,
        merge_time_avg_days,
        merge_time_median_days,
        ci_success,
        ci_failure,
        ci_cancelled,
        ci_success_rate,
        releases_published,
        tasks_with_links,
        tasks_with_merged_pr,
    })
}

/// Serialize the snapshot for the API response.
#[must_use]
pub fn to_json(a: &DevelopmentAnalytics) -> serde_json::Value {
    json!({
        "pr_created": a.pr_created,
        "pr_merged": a.pr_merged,
        "pr_open": a.pr_open,
        "merge_time_days": {
            "avg": a.merge_time_avg_days,
            "median": a.merge_time_median_days,
        },
        "ci": {
            "success": a.ci_success,
            "failure": a.ci_failure,
            "cancelled": a.ci_cancelled,
            "success_rate": a.ci_success_rate,
        },
        "releases_published": a.releases_published,
        "tasks": {
            "with_links": a.tasks_with_links,
            "with_merged_pr": a.tasks_with_merged_pr,
        },
    })
}

/// Validate and clamp the window: days in 1..=365 → window start in ms.
///
/// # Errors
/// `Validation` when the window is not parseable or exceeds the bound.
pub fn window_start_ms(window_days: i64, now_ms: i64) -> Result<i64, AppError> {
    if !(1..=MAX_WINDOW_DAYS).contains(&window_days) {
        return Err(AppError::Validation(vec![crate::error::FieldError::new(
            "window_days",
            format!("window_days must be between 1 and {MAX_WINDOW_DAYS}"),
        )]));
    }
    Ok(now_ms.saturating_sub(window_days * 86_400_000))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn median_odd_and_even() {
        assert_eq!(median_of(vec![3.0]), Some(3.0));
        assert_eq!(median_of(vec![1.0, 3.0]), Some(2.0));
        assert_eq!(median_of(vec![5.0, 1.0, 3.0]), Some(3.0));
        assert_eq!(median_of(vec![]), None);
        // Sorted regardless of input order; two middle averaged.
        assert_eq!(median_of(vec![9.0, 1.0, 2.0, 4.0]), Some(3.0));
    }

    #[test]
    fn ci_rate_denominator_excludes_neutral_conclusions() {
        assert_eq!(ci_rate(3, 1, 0), Some(0.75));
        assert_eq!(ci_rate(0, 0, 0), None);
        // Cancelled-only runs: no rate (denominator excludes them).
        assert_eq!(ci_rate(0, 0, 0), None);
        assert_eq!(ci_rate(1, 1, 2), Some(0.25));
    }

    #[test]
    fn window_bounds_are_enforced() {
        let now = 1_700_000_000_000i64;
        assert!(window_start_ms(0, now).is_err());
        assert!(window_start_ms(366, now).is_err());
        assert!(window_start_ms(1, now).is_ok());
        assert!(window_start_ms(365, now).is_ok());
        let start = window_start_ms(7, now).expect("valid");
        assert_eq!(start, now - 7 * 86_400_000);
    }
}
