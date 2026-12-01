//! Automation operations API (Increment 18): team-scoped operational
//! visibility over the existing execution records, intents, and DLQ.
//!
//! Authorization mirrors the established boundary: reads resolve the
//! caller's team membership and require Manager and above (`Manager`
//! reads rule execution history today); the guarded DLQ replay requires
//! `ManageRules` (Owner/Admin). Outsiders and guests receive the standard
//! 404 so cross-team enumeration stays impossible. Team scope is enforced
//! in SQL, never the frontend.
//!
//! Data discipline: every metric originates from authoritative tables
//! (`rule_executions`, `automation_outbox`, `rule_action_results`,
//! `domain_events`); nothing is computed or cached client-side. Intent
//! payloads are deliberately NOT exposed — they may carry notification or
//! message content; diagnostics are limited to the bounded, sanitized
//! `last_error_*` fields recorded at failure time. The execution timeline
//! contains only persisted timestamps — no synthetic lifecycle events.

use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Map, Value};
use sqlx::Row;

use crate::auth::AuthedUser;
use crate::authorization::Role;
use crate::db::{Args, Conn};
use crate::error::AppError;
use crate::state::AppState;

use super::api::{require_history_access, require_manage_rules, rule_field_error};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/teams/{team_id}/automation/overview", get(team_overview))
        .route(
            "/teams/{team_id}/automation/executions",
            get(list_executions),
        )
        .route(
            "/teams/{team_id}/automation/executions/{execution_id}",
            get(execution_detail),
        )
        .route("/teams/{team_id}/automation/intents", get(list_intents))
        .route(
            "/teams/{team_id}/automation/intents/{intent_id}/replay",
            post(replay_intent),
        )
}

/// Resolve the caller's team membership; outsiders/guests 404.
async fn resolve_team_access(
    conn: &mut Conn<'_>,
    team_id: &str,
    user_id: &str,
) -> Result<Role, AppError> {
    let membership = crate::authorization::get_membership(conn, team_id, user_id).await?;
    membership
        .map(|m| m.role)
        .ok_or(AppError::NotFound("team not found"))
}

// ---------------------------------------------------------------------------
// Team overview (aggregations)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct OverviewQuery {
    /// Metrics window in hours; 1..=720 (30 days). All-time counts are
    /// always returned alongside the window.
    #[serde(default)]
    pub window_hours: Option<u32>,
}

const DAY_MS: i64 = 86_400_000;

async fn team_overview(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(team_id): Path<String>,
    Query(query): Query<OverviewQuery>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    let role = resolve_team_access(&mut conn, &team_id, &user.id).await?;
    require_history_access(Some(role))?;

    let now = crate::util::now_ms();
    let window_hours = query.window_hours.unwrap_or(168).clamp(1, 720);
    let window_start = now - (i64::from(window_hours) * 3_600_000);

    // All-time + window execution counts (one indexed scan per bucket).
    let exec_rows = conn
        .fetch_all(
            "SELECT status, condition_result, COUNT(*) AS n FROM rule_executions \
             WHERE team_id = ? GROUP BY status, condition_result",
            args_s(&team_id),
        )
        .await?;
    let mut exec_total = 0i64;
    let mut matched = 0i64;
    let mut not_matched = 0i64;
    let mut completed = 0i64;
    let mut failed = 0i64;
    let mut planned = 0i64;
    for row in &exec_rows {
        let n = row.try_get::<i64, _>("n")?;
        exec_total += n;
        match row.try_get::<String, _>("condition_result")?.as_str() {
            "matched" => matched += n,
            _ => not_matched += n,
        }
        match row.try_get::<String, _>("status")?.as_str() {
            "completed" => completed += n,
            "failed" => failed += n,
            _ => planned += n,
        }
    }

    let win_rows = conn
        .fetch_all(
            "SELECT status, COUNT(*) AS n FROM rule_executions \
             WHERE team_id = ? AND created_at >= ? GROUP BY status",
            {
                let mut a = Args::new();
                a.s(&team_id).i(window_start);
                a
            },
        )
        .await?;
    let mut win_total = 0i64;
    let mut win_completed = 0i64;
    let mut win_failed = 0i64;
    for row in &win_rows {
        let n = row.try_get::<i64, _>("n")?;
        win_total += n;
        match row.try_get::<String, _>("status")?.as_str() {
            "completed" => win_completed += n,
            "failed" => win_failed += n,
            _ => {}
        }
    }

    // Intent health: the outbox has no team_id column — scope through the
    // execution join (indexed on execution id).
    let intent_rows = conn
        .fetch_all(
            "SELECT o.status, COUNT(*) AS n FROM automation_outbox o \
             JOIN rule_executions e ON e.id = o.execution_id \
             WHERE e.team_id = ? GROUP BY o.status",
            args_s(&team_id),
        )
        .await?;
    let mut intents = Map::new();
    for key in [
        "pending",
        "processing",
        "delivered",
        "retryable_failed",
        "dead_letter",
    ] {
        intents.insert(key.into(), Value::from(0i64));
    }
    for row in &intent_rows {
        let status = row.try_get::<String, _>("status")?;
        if let Some(existing) = intents.get_mut(&status) {
            *existing = Value::from(row.try_get::<i64, _>("n")?);
        }
    }

    // Oldest pending-or-retrying intent age: null when the queue is clean.
    let oldest = conn
        .fetch_optional(
            "SELECT MIN(o.created_at) AS oldest FROM automation_outbox o \
             JOIN rule_executions e ON e.id = o.execution_id \
             WHERE e.team_id = ? AND o.status IN ('pending', 'retryable_failed')",
            args_s(&team_id),
        )
        .await?
        .and_then(|r| r.try_get::<Option<i64>, _>("oldest").ok())
        .flatten()
        .map(|created| now.saturating_sub(created));

    // Action-type distribution (all time).
    let action_rows = conn
        .fetch_all(
            "SELECT o.action_type, COUNT(*) AS n FROM automation_outbox o \
             JOIN rule_executions e ON e.id = o.execution_id \
             WHERE e.team_id = ? GROUP BY o.action_type",
            args_s(&team_id),
        )
        .await?;
    let mut actions = Map::new();
    for row in &action_rows {
        actions.insert(
            row.try_get::<String, _>("action_type")?,
            Value::from(row.try_get::<i64, _>("n")?),
        );
    }

    // Trigger distribution (all time).
    let trigger_rows = conn
        .fetch_all(
            "SELECT trigger_type, COUNT(*) AS n FROM rule_executions \
             WHERE team_id = ? GROUP BY trigger_type",
            args_s(&team_id),
        )
        .await?;
    let mut triggers = Map::new();
    for row in &trigger_rows {
        triggers.insert(
            row.try_get::<String, _>("trigger_type")?,
            Value::from(row.try_get::<i64, _>("n")?),
        );
    }

    // Daily series within the window: portable integer day bucketing on the
    // epoch-ms column (UTC day boundaries, all engines). Bucket by
    // subtraction/modulo, NOT integer division: MySQL `/` on two integers
    // yields DECIMAL (undecodable through the sqlx Any driver), while `%` on
    // integers is integer-typed on PostgreSQL, MySQL, and SQLite alike.
    let series_rows = conn
        .fetch_all(
            "SELECT (created_at - (created_at % 86400000)) AS day_bucket, COUNT(*) AS n, \
                    COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed \
             FROM rule_executions WHERE team_id = ? AND created_at >= ? \
             GROUP BY day_bucket ORDER BY day_bucket",
            {
                let mut a = Args::new();
                a.s(&team_id).i(window_start);
                a
            },
        )
        .await?;
    let mut series = Vec::with_capacity(series_rows.len());
    for row in &series_rows {
        let day = row.try_get::<i64, _>("day_bucket")? / DAY_MS;
        series.push(serde_json::json!({
            "date": day_bucket_to_iso(day),
            "total": row.try_get::<i64, _>("n")?,
            "failed": row.try_get::<i64, _>("failed")?,
        }));
    }

    // Rule counts for the automations page cards.
    let rule_rows = conn
        .fetch_all(
            "SELECT CASE WHEN enabled THEN 1 ELSE 0 END AS enabled, COUNT(*) AS n \
             FROM rules WHERE team_id = ? AND archived_at IS NULL GROUP BY enabled",
            args_s(&team_id),
        )
        .await?;
    let mut rules_active = 0i64;
    let mut rules_paused = 0i64;
    for row in &rule_rows {
        if row.try_get::<i64, _>("enabled")? != 0 {
            rules_active = row.try_get::<i64, _>("n")?;
        } else {
            rules_paused = row.try_get::<i64, _>("n")?;
        }
    }

    // Scheduler health (Increment 20): durable schedules and their next fire.
    let schedule_rows = conn
        .fetch_all(
            "SELECT state, COUNT(*) AS n FROM automation_schedules WHERE team_id = ? GROUP BY state",
            args_s(&team_id),
        )
        .await?;
    let mut schedules_active = 0i64;
    let mut schedules_paused = 0i64;
    for row in &schedule_rows {
        match row.try_get::<String, _>("state")?.as_str() {
            "active" => schedules_active = row.try_get::<i64, _>("n")?,
            "paused" => schedules_paused = row.try_get::<i64, _>("n")?,
            _ => {}
        }
    }
    let due_now = conn
        .fetch_optional(
            "SELECT COUNT(*) AS n FROM automation_schedules WHERE team_id = ? AND state = 'active' AND next_due_at IS NOT NULL AND next_due_at <= ?",
            {
                let mut a = Args::new();
                a.s(&team_id).i(now);
                a
            },
        )
        .await?
        .map_or(0, |r| r.try_get::<i64, _>("n").unwrap_or(0));
    let next_fire_at = conn
        .fetch_optional(
            "SELECT MIN(next_due_at) AS next FROM automation_schedules WHERE team_id = ? AND state = 'active' AND next_due_at IS NOT NULL",
            args_s(&team_id),
        )
        .await?
        .and_then(|r| r.try_get::<Option<i64>, _>("next").ok())
        .flatten();

    Ok(Json(serde_json::json!({
        "window_hours": window_hours,
        "rules": { "active": rules_active, "disabled": rules_paused },
        "executions": {
            "total": exec_total,
            "matched": matched,
            "not_matched": not_matched,
            "completed": completed,
            "failed": failed,
            "planned": planned,
        },
        "window": {
            "total": win_total,
            "completed": win_completed,
            "failed": win_failed,
        },
        "intents": intents,
        "oldest_pending_intent_age_ms": oldest,
        "actions": actions,
        "triggers": triggers,
        "series": series,
        "scheduler": {
            "active": schedules_active,
            "paused": schedules_paused,
            "due_now": due_now,
            "next_fire_at": next_fire_at,
        },
    })))
}

fn args_s(value: &str) -> Args<'_> {
    let mut a = Args::new();
    a.s(value);
    a
}

/// Epoch-day bucket → `YYYY-MM-DD` (UTC).
fn day_bucket_to_iso(day: i64) -> String {
    let midnight = (day * DAY_MS) / 1000;
    match time::OffsetDateTime::from_unix_timestamp(midnight) {
        Ok(dt) => dt.date().to_string(),
        Err(_) => String::new(),
    }
}

// ---------------------------------------------------------------------------
// Execution explorer
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ListExecutionsQuery {
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub page_size: Option<u32>,
    #[serde(default)]
    pub rule_id: Option<String>,
    #[serde(default)]
    pub trigger_type: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub condition_result: Option<String>,
    #[serde(default)]
    pub origin: Option<String>,
    /// Inclusive epoch-ms lower bound on `rule_executions.created_at`.
    #[serde(default)]
    pub from_ms: Option<i64>,
    /// Inclusive epoch-ms upper bound.
    #[serde(default)]
    pub to_ms: Option<i64>,
    /// `created_at:asc` (default `created_at:desc`); id tiebreak keeps the
    /// order stable across pages.
    #[serde(default)]
    pub sort: Option<String>,
}

const MAX_RANGE_MS: i64 = 90 * DAY_MS;

async fn list_executions(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(team_id): Path<String>,
    Query(query): Query<ListExecutionsQuery>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    let role = resolve_team_access(&mut conn, &team_id, &user.id).await?;
    require_history_access(Some(role))?;

    let page = query.page.unwrap_or(1).max(1);
    let page_size = query.page_size.unwrap_or(25).clamp(1, 100);
    let offset = i64::from(page - 1) * i64::from(page_size);
    let descending = match query.sort.as_deref() {
        None | Some("created_at:desc") => true,
        Some("created_at:asc") => false,
        Some(other) => {
            return Err(rule_field_error(
                "sort",
                format!("unknown sort `{other}`; expected created_at:asc or created_at:desc"),
            ));
        }
    };
    if let (Some(from), Some(to)) = (query.from_ms, query.to_ms) {
        if from > to {
            return Err(rule_field_error(
                "from_ms",
                "`from_ms` must not exceed `to_ms`".into(),
            ));
        }
        if to - from > MAX_RANGE_MS {
            return Err(rule_field_error(
                "from_ms",
                "time range must not exceed 90 days".into(),
            ));
        }
    }
    let status = validate_enum_filter(
        "status",
        query.status.as_ref(),
        &["planned", "completed", "failed"],
    )?;
    let condition_result = validate_enum_filter(
        "condition_result",
        query.condition_result.as_ref(),
        &["matched", "not_matched"],
    )?;
    let origin = validate_enum_filter(
        "origin",
        query.origin.as_ref(),
        &["user", "automation", "integration"],
    )?;
    if let Some(trigger) = &query.trigger_type {
        super::events::trigger_namespace(trigger).ok_or_else(|| {
            rule_field_error("trigger_type", format!("unknown trigger `{trigger}`"))
        })?;
    }

    let mut where_clause = String::from(" WHERE e.team_id = ?");
    let mut count_args = Args::new();
    count_args.s(&team_id);
    if let Some(rule) = &query.rule_id {
        where_clause.push_str(" AND e.rule_id = ?");
        count_args.s(rule.clone());
    }
    if let Some(trigger) = &query.trigger_type {
        where_clause.push_str(" AND e.trigger_type = ?");
        count_args.s(trigger.clone());
    }
    if let Some(status) = &status {
        where_clause.push_str(" AND e.status = ?");
        count_args.s((*status).to_string());
    }
    if let Some(result) = &condition_result {
        where_clause.push_str(" AND e.condition_result = ?");
        count_args.s((*result).to_string());
    }
    if let Some(origin) = &origin {
        where_clause.push_str(" AND de.origin = ?");
        count_args.s((*origin).to_string());
    }
    if let Some(from) = query.from_ms {
        where_clause.push_str(" AND e.created_at >= ?");
        count_args.i(from);
    }
    if let Some(to) = query.to_ms {
        where_clause.push_str(" AND e.created_at <= ?");
        count_args.i(to);
    }

    let total = conn
        .fetch_optional(
            &format!(
                "SELECT COUNT(*) AS n FROM rule_executions e \
                 JOIN domain_events de ON de.id = e.event_id{where_clause}"
            ),
            count_args,
        )
        .await?
        .map_or(0, |r| r.try_get::<i64, _>("n").unwrap_or(0));

    let order = if descending { "DESC" } else { "ASC" };
    // Page query binds in the same order as the count query, then size/offset.
    let mut args = Args::new();
    args.s(&team_id);
    if let Some(rule) = &query.rule_id {
        args.s(rule);
    }
    if let Some(trigger) = &query.trigger_type {
        args.s(trigger);
    }
    if let Some(status) = &status {
        args.s((*status).to_string());
    }
    if let Some(result) = &condition_result {
        args.s((*result).to_string());
    }
    if let Some(origin) = &origin {
        args.s((*origin).to_string());
    }
    if let Some(from) = query.from_ms {
        args.i(from);
    }
    if let Some(to) = query.to_ms {
        args.i(to);
    }
    args.i(i64::from(page_size)).i(offset);

    let rows = conn
        .fetch_all(
            &format!(
                "SELECT e.id, e.rule_id, r.name AS rule_name, e.rule_version, e.trigger_type, \
                        e.condition_result, e.status, e.error_category, e.error_detail, \
                        e.created_at, e.completed_at, de.event_type, de.origin, de.occurred_at, \
                        de.actor_id \
                 FROM rule_executions e \
                 JOIN domain_events de ON de.id = e.event_id \
                 JOIN rules r ON r.id = e.rule_id{where_clause} \
                 ORDER BY e.created_at {order}, e.id {order} LIMIT ? OFFSET ?"
            ),
            args,
        )
        .await?;
    let items = rows
        .iter()
        .map(execution_row_to_json)
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(Json(serde_json::json!({
        "items": items,
        "page": page,
        "page_size": page_size,
        "total": total,
    })))
}

fn validate_enum_filter<'a>(
    field: &'static str,
    value: Option<&'a String>,
    allowed: &[&str],
) -> Result<Option<&'a str>, AppError> {
    match value {
        None => Ok(None),
        Some(v) if allowed.contains(&v.as_str()) => Ok(Some(v.as_str())),
        Some(v) => Err(rule_field_error(
            field,
            format!("unknown value `{v}`; expected one of: {allowed:?}"),
        )),
    }
}

fn execution_row_to_json(row: &sqlx::any::AnyRow) -> Result<Value, AppError> {
    let created_at = row.try_get::<i64, _>("created_at")?;
    let completed_at: Option<i64> = row.try_get("completed_at")?;
    Ok(serde_json::json!({
        "id": row.try_get::<String, _>("id")?,
        "rule_id": row.try_get::<String, _>("rule_id")?,
        "rule_name": row.try_get::<String, _>("rule_name")?,
        "rule_version": row.try_get::<i64, _>("rule_version")?,
        "trigger_type": row.try_get::<String, _>("trigger_type")?,
        "event_type": row.try_get::<String, _>("event_type")?,
        "event_origin": row.try_get::<String, _>("origin")?,
        "occurred_at": row.try_get::<i64, _>("occurred_at")?,
        "actor_id": row.try_get::<Option<String>, _>("actor_id")?,
        "condition_result": row.try_get::<String, _>("condition_result")?,
        "status": row.try_get::<String, _>("status")?,
        "error_category": row.try_get::<Option<String>, _>("error_category")?,
        "error_detail": row.try_get::<Option<String>, _>("error_detail")?,
        "created_at": created_at,
        "completed_at": completed_at,
        // Derived presentation value, not a persisted column.
        "duration_ms": completed_at.map(|done| done.saturating_sub(created_at)),
    }))
}

// ---------------------------------------------------------------------------
// Execution detail (timeline from persisted facts only)
// ---------------------------------------------------------------------------

async fn load_team_execution(
    conn: &mut Conn<'_>,
    team_id: &str,
    execution_id: &str,
) -> Result<Value, AppError> {
    let mut args = Args::new();
    args.s(team_id).s(execution_id);
    let row = conn
        .fetch_optional(
            "SELECT e.id, e.rule_id, r.name AS rule_name, e.rule_version, e.trigger_type, \
                    e.condition_result, e.status, e.planned_actions, e.error_category, \
                    e.error_detail, e.created_at, e.completed_at, \
                    de.id AS event_id, de.event_type, de.origin, de.occurred_at, de.actor_id, \
                    de.previous_state, de.new_state \
             FROM rule_executions e \
             JOIN domain_events de ON de.id = e.event_id \
             JOIN rules r ON r.id = e.rule_id \
             WHERE e.team_id = ? AND e.id = ?",
            args,
        )
        .await?
        .ok_or(AppError::NotFound("execution not found"))?;

    let mut args = Args::new();
    args.s(execution_id);
    let ledger = conn
        .fetch_all(
            "SELECT ar.action_type, ar.outcome, ar.detail, ar.created_at, o.status AS outbox_status \
             FROM rule_action_results ar \
             JOIN automation_outbox o ON o.id = ar.outbox_id \
             WHERE ar.execution_id = ?",
            args,
        )
        .await?;

    let mut args = Args::new();
    args.s(execution_id);
    let intents = conn
        .fetch_all(
            "SELECT id, action_type, status, attempts, next_attempt_at, worker_id, claimed_at, \
                    lease_expires_at, last_error_category, last_error_detail, created_at, \
                    updated_at, completed_at \
             FROM automation_outbox WHERE execution_id = ? ORDER BY created_at, id",
            args,
        )
        .await?;

    let created_at = row.try_get::<i64, _>("created_at")?;
    let completed_at: Option<i64> = row.try_get("completed_at")?;

    // Timeline: only persisted timestamps. `duration_ms` is derived.
    let mut timeline: Vec<Value> = Vec::new();
    timeline.push(serde_json::json!({
        "at": row.try_get::<i64, _>("occurred_at")?,
        "kind": "event_recorded",
        "event_type": row.try_get::<String, _>("event_type")?,
        "origin": row.try_get::<String, _>("origin")?,
    }));
    timeline.push(serde_json::json!({
        "at": created_at,
        "kind": "execution_created",
    }));
    for action in &ledger {
        timeline.push(serde_json::json!({
            "at": action.try_get::<i64, _>("created_at")?,
            "kind": "action_recorded",
            "action_type": action.try_get::<String, _>("action_type")?,
            "outcome": action.try_get::<String, _>("outcome")?,
        }));
    }
    for intent in &intents {
        if let Some(done) = intent.try_get::<Option<i64>, _>("completed_at")? {
            timeline.push(serde_json::json!({
                "at": done,
                "kind": "intent_settled",
                "intent_id": intent.try_get::<String, _>("id")?,
                "action_type": intent.try_get::<String, _>("action_type")?,
                "status": intent.try_get::<String, _>("status")?,
            }));
        }
    }
    timeline.sort_by_key(|entry| entry["at"].as_i64().unwrap_or(i64::MAX));

    let mut intent_items = Vec::with_capacity(intents.len());
    for intent in &intents {
        intent_items.push(serde_json::json!({
            "id": intent.try_get::<String, _>("id")?,
            "action_type": intent.try_get::<String, _>("action_type")?,
            "status": intent.try_get::<String, _>("status")?,
            "attempts": intent.try_get::<i64, _>("attempts")?,
            "next_attempt_at": intent.try_get::<i64, _>("next_attempt_at")?,
            "worker_id": intent.try_get::<Option<String>, _>("worker_id")?,
            "claimed_at": intent.try_get::<Option<i64>, _>("claimed_at")?,
            "lease_expires_at": intent.try_get::<Option<i64>, _>("lease_expires_at")?,
            "last_error_category": intent.try_get::<Option<String>, _>("last_error_category")?,
            "last_error_detail": intent.try_get::<Option<String>, _>("last_error_detail")?,
            "created_at": intent.try_get::<i64, _>("created_at")?,
            "updated_at": intent.try_get::<i64, _>("updated_at")?,
            "completed_at": intent.try_get::<Option<i64>, _>("completed_at")?,
        }));
    }

    let mut action_items = Vec::with_capacity(ledger.len());
    for action in &ledger {
        action_items.push(serde_json::json!({
            "action_type": action.try_get::<String, _>("action_type")?,
            "outcome": action.try_get::<String, _>("outcome")?,
            "outbox_status": action.try_get::<String, _>("outbox_status")?,
            "detail": action.try_get::<Option<String>, _>("detail")?,
            "recorded_at": action.try_get::<i64, _>("created_at")?,
        }));
    }

    Ok(serde_json::json!({
        "id": row.try_get::<String, _>("id")?,
        "rule_id": row.try_get::<String, _>("rule_id")?,
        "rule_name": row.try_get::<String, _>("rule_name")?,
        "rule_version": row.try_get::<i64, _>("rule_version")?,
        "trigger_type": row.try_get::<String, _>("trigger_type")?,
        "event_id": row.try_get::<String, _>("event_id")?,
        "event_type": row.try_get::<String, _>("event_type")?,
        "event_origin": row.try_get::<String, _>("origin")?,
        "occurred_at": row.try_get::<i64, _>("occurred_at")?,
        "actor_id": row.try_get::<Option<String>, _>("actor_id")?,
        "condition_result": row.try_get::<String, _>("condition_result")?,
        "status": row.try_get::<String, _>("status")?,
        "planned_actions": row.try_get::<Option<String>, _>("planned_actions")?,
        "error_category": row.try_get::<Option<String>, _>("error_category")?,
        "error_detail": row.try_get::<Option<String>, _>("error_detail")?,
        "created_at": created_at,
        "completed_at": completed_at,
        "duration_ms": completed_at.map(|done| done.saturating_sub(created_at)),
        "actions": action_items,
        "intents": intent_items,
        "timeline": timeline,
    }))
}

async fn execution_detail(
    State(state): State<AppState>,
    user: AuthedUser,
    Path((team_id, execution_id)): Path<(String, String)>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    let role = resolve_team_access(&mut conn, &team_id, &user.id).await?;
    require_history_access(Some(role))?;
    Ok(Json(
        load_team_execution(&mut conn, &team_id, &execution_id).await?,
    ))
}

// ---------------------------------------------------------------------------
// Intent (outbox) inspection
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ListIntentsQuery {
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub page_size: Option<u32>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub action_type: Option<String>,
    /// `dead_letter` only — the DLQ view.
    #[serde(default)]
    pub dlq: Option<bool>,
}

async fn list_intents(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(team_id): Path<String>,
    Query(query): Query<ListIntentsQuery>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    let role = resolve_team_access(&mut conn, &team_id, &user.id).await?;
    require_history_access(Some(role))?;

    let page = query.page.unwrap_or(1).max(1);
    let page_size = query.page_size.unwrap_or(25).clamp(1, 100);
    let offset = i64::from(page - 1) * i64::from(page_size);
    let status = validate_enum_filter(
        "status",
        query.status.as_ref(),
        &[
            "pending",
            "processing",
            "delivered",
            "retryable_failed",
            "dead_letter",
        ],
    )?;
    let action_type = validate_enum_filter(
        "action_type",
        query.action_type.as_ref(),
        &["add_comment", "send_notification", "send_message"],
    )?;

    let mut where_clause = String::from(" WHERE e.team_id = ?");
    let mut count_args = Args::new();
    count_args.s(&team_id);
    if query.dlq == Some(true) {
        where_clause.push_str(" AND o.status = 'dead_letter'");
    } else if let Some(status) = &status {
        where_clause.push_str(" AND o.status = ?");
        count_args.s((*status).to_string());
    }
    if let Some(action) = &action_type {
        where_clause.push_str(" AND o.action_type = ?");
        count_args.s((*action).to_string());
    }

    let total = conn
        .fetch_optional(
            &format!(
                "SELECT COUNT(*) AS n FROM automation_outbox o \
                 JOIN rule_executions e ON e.id = o.execution_id{where_clause}"
            ),
            count_args,
        )
        .await?
        .map_or(0, |r| r.try_get::<i64, _>("n").unwrap_or(0));

    let mut args = Args::new();
    args.s(&team_id);
    if query.dlq != Some(true)
        && let Some(status) = &status
    {
        args.s((*status).to_string());
    }
    if let Some(action) = &action_type {
        args.s((*action).to_string());
    }
    args.i(i64::from(page_size)).i(offset);

    let rows = conn
        .fetch_all(
            &format!(
                "SELECT o.id, o.execution_id, o.rule_id, r.name AS rule_name, o.action_type, \
                        o.status, o.attempts, o.next_attempt_at, o.worker_id, o.claimed_at, \
                        o.lease_expires_at, o.last_error_category, o.last_error_detail, \
                        o.created_at, o.updated_at, o.completed_at \
                 FROM automation_outbox o \
                 JOIN rule_executions e ON e.id = o.execution_id \
                 JOIN rules r ON r.id = o.rule_id{where_clause} \
                 ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?"
            ),
            args,
        )
        .await?;
    let items = rows
        .iter()
        .map(|row| {
            Ok(serde_json::json!({
                "id": row.try_get::<String, _>("id")?,
                "execution_id": row.try_get::<String, _>("execution_id")?,
                "rule_id": row.try_get::<String, _>("rule_id")?,
                "rule_name": row.try_get::<String, _>("rule_name")?,
                "action_type": row.try_get::<String, _>("action_type")?,
                "status": row.try_get::<String, _>("status")?,
                "attempts": row.try_get::<i64, _>("attempts")?,
                "next_attempt_at": row.try_get::<i64, _>("next_attempt_at")?,
                "worker_id": row.try_get::<Option<String>, _>("worker_id")?,
                "claimed_at": row.try_get::<Option<i64>, _>("claimed_at")?,
                "lease_expires_at": row.try_get::<Option<i64>, _>("lease_expires_at")?,
                "last_error_category": row.try_get::<Option<String>, _>("last_error_category")?,
                "last_error_detail": row.try_get::<Option<String>, _>("last_error_detail")?,
                "created_at": row.try_get::<i64, _>("created_at")?,
                "updated_at": row.try_get::<i64, _>("updated_at")?,
                "completed_at": row.try_get::<Option<i64>, _>("completed_at")?,
            }))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(Json(serde_json::json!({
        "items": items,
        "page": page,
        "page_size": page_size,
        "total": total,
    })))
}

// ---------------------------------------------------------------------------
// DLQ replay (guarded, audited)
// ---------------------------------------------------------------------------

async fn replay_intent(
    State(state): State<AppState>,
    user: AuthedUser,
    Path((team_id, intent_id)): Path<(String, String)>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.begin().await?;
    let role = resolve_team_access(&mut conn, &team_id, &user.id).await?;
    require_manage_rules(Some(role))?;

    // Snapshot the persisted failure history BEFORE the replay resets the
    // live diagnostics; the audit trail preserves it.
    let mut args = Args::new();
    args.s(team_id.as_str()).s(intent_id.as_str());
    let prior = conn
        .fetch_optional(
            "SELECT o.id, o.rule_id, r.name AS rule_name, o.action_type, o.attempts, \
                    o.last_error_category, o.last_error_detail \
             FROM automation_outbox o \
             JOIN rule_executions e ON e.id = o.execution_id \
             JOIN rules r ON r.id = o.rule_id \
             WHERE e.team_id = ? AND o.id = ?",
            args,
        )
        .await?
        .ok_or(AppError::NotFound("intent not found"))?;
    let attempts = prior.try_get::<i64, _>("attempts")?;
    let error_category: Option<String> = prior.try_get("last_error_category")?;
    let error_detail: Option<String> = prior.try_get("last_error_detail")?;
    let rule_name: String = prior.try_get("rule_name")?;
    let action_type: String = prior.try_get("action_type")?;

    // CAS replay: concurrent replays converge (the loser matches zero rows).
    let now = crate::util::now_ms();
    let mut args = Args::new();
    args.i(now).i(now).s(intent_id.as_str());
    let affected = conn
        .execute(
            "UPDATE automation_outbox SET status = 'pending', attempts = 0, \
             next_attempt_at = ?, updated_at = ?, last_error_category = NULL, \
             last_error_detail = NULL WHERE id = ? AND status = 'dead_letter'",
            args,
        )
        .await?;
    if affected == 0 {
        return Err(AppError::Conflict(
            "intent is no longer dead-lettered (it may have been replayed concurrently)".into(),
        ));
    }

    let summary = format!(
        "replayed {action_type} intent for rule \"{rule_name}\" (prior attempts: {attempts}, \
         prior error: {})",
        error_category.as_deref().unwrap_or("unspecified")
    );
    crate::activity::record(
        &mut conn,
        &team_id,
        None,
        None,
        Some(&user.id),
        "automation_intent_replayed",
        None,
        None,
        Some(&summary),
    )
    .await?;
    conn.commit().await?;

    Ok(Json(serde_json::json!({
        "id": intent_id,
        "status": "pending",
        "replayed_at": now,
        "prior_attempts": attempts,
        "prior_error_category": error_category,
        "prior_error_detail": error_detail,
    })))
}
