//! Schedule management API (Increment 20): create/replace/pause/resume/cancel
//! the single durable schedule attached to a rule, plus occurrence history.
//!
//! Authorization: reads require Manager and above (mirrors execution
//! history); all lifecycle operations require `ManageRules` (Owner/Admin).
//! The rule's team scope resolves membership; outsiders/guests 404.

use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::Value;
use sqlx::Row;

use crate::auth::AuthedUser;
use crate::db::Args;
use crate::error::{AppError, FieldError};
use crate::state::AppState;

use super::recurrence::Recurrence;
use crate::rules::api::{require_history_access, require_manage_rules};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/rules/{rule_id}/schedule",
            get(get_schedule).put(put_schedule).delete(delete_schedule),
        )
        .route("/rules/{rule_id}/schedule/pause", post(pause_schedule))
        .route("/rules/{rule_id}/schedule/resume", post(resume_schedule))
        .route(
            "/rules/{rule_id}/schedule/occurrences",
            get(list_occurrences),
        )
}

/// Resolve the rule's team + caller's membership; outsiders 404.
async fn resolve_rule(
    conn: &mut crate::db::Conn<'_>,
    rule_id: &str,
    user_id: &str,
) -> Result<(String, Value, Option<crate::authorization::Role>), AppError> {
    let mut args = Args::new();
    args.s(rule_id);
    let row = conn
        .fetch_optional(
            "SELECT id, team_id, trigger_type, current_version, CASE WHEN archived_at IS NULL \
             THEN 0 ELSE 1 END AS archived FROM rules WHERE id = ?",
            args,
        )
        .await?
        .ok_or(AppError::NotFound("rule not found"))?;
    let team_id: String = row.try_get("team_id")?;
    let membership = crate::authorization::get_membership(conn, &team_id, user_id).await?;
    if membership.is_none() {
        return Err(AppError::NotFound("rule not found"));
    }
    let doc = serde_json::json!({
        "trigger_type": row.try_get::<String, _>("trigger_type")?,
        "current_version": row.try_get::<i64, _>("current_version")?,
        "archived": row.try_get::<i64, _>("archived")? != 0,
    });
    Ok((team_id, doc, membership.map(|m| m.role)))
}

fn schedule_row_to_json(row: &sqlx::any::AnyRow, now: i64) -> Result<Value, AppError> {
    let definition_json: String = row.try_get("definition")?;
    let definition: Value =
        serde_json::from_str(&definition_json).map_err(|e| AppError::internal(e.to_string()))?;
    let next_due_at: Option<i64> = row.try_get("next_due_at")?;
    Ok(serde_json::json!({
        "id": row.try_get::<String, _>("id")?,
        "rule_id": row.try_get::<String, _>("rule_id")?,
        "team_id": row.try_get::<String, _>("team_id")?,
        "definition": definition,
        "timezone": row.try_get::<String, _>("timezone")?,
        "state": row.try_get::<String, _>("state")?,
        "next_due_at": next_due_at,
        // Derived presentation value.
        "next_due_in_ms": next_due_at.map(|due| due - now),
        "last_fired_at": row.try_get::<Option<i64>, _>("last_fired_at")?,
        "created_by": row.try_get::<String, _>("created_by")?,
        "created_at": row.try_get::<i64, _>("created_at")?,
        "updated_at": row.try_get::<i64, _>("updated_at")?,
    }))
}

async fn find_schedule(
    conn: &mut crate::db::Conn<'_>,
    rule_id: &str,
    now: i64,
) -> Result<Option<Value>, AppError> {
    let mut args = Args::new();
    args.s(rule_id);
    let row = conn
        .fetch_optional(
            "SELECT id, rule_id, team_id, definition, timezone, state, next_due_at, \
             last_fired_at, created_by, created_at, updated_at \
             FROM automation_schedules WHERE rule_id = ?",
            args,
        )
        .await?;
    row.map(|r| schedule_row_to_json(&r, now)).transpose()
}

async fn get_schedule(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(rule_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    let (team_id, _doc, role) = resolve_rule(&mut conn, &rule_id, &user.id).await?;
    require_history_access(role)?;
    let now = crate::util::now_ms();
    let schedule = find_schedule(&mut conn, &rule_id, now)
        .await?
        .ok_or(AppError::NotFound("schedule not found"))?;
    let _ = team_id;
    Ok(Json(schedule))
}

#[derive(Deserialize)]
pub struct PutScheduleRequest {
    pub kind: String,
    /// HH:MM for daily/weekly/monthly.
    #[serde(default)]
    pub time: Option<String>,
    /// ISO weekdays 1-7 for weekly.
    #[serde(default)]
    pub weekdays: Option<Vec<u8>>,
    /// 1-31 for monthly.
    #[serde(default)]
    pub day_of_month: Option<u8>,
    /// RFC 3339 instant for once.
    #[serde(default)]
    pub at: Option<String>,
    /// Minutes for interval (1-10080).
    #[serde(default)]
    pub every_minutes: Option<i64>,
    /// RFC 3339 anchor for interval.
    #[serde(default)]
    pub start_at: Option<String>,
    /// IANA timezone; wall-clock kinds resolve here.
    pub timezone: String,
}

/// Build the canonical definition JSON from typed parts, then validate it
/// through the same parser the worker uses at fire time.
fn build_definition(body: &PutScheduleRequest) -> Result<String, AppError> {
    let fe = |m: String| AppError::Validation(vec![FieldError::new("definition", m)]);
    let json = match body.kind.as_str() {
        "once" => {
            serde_json::json!({ "at": body.at.clone().ok_or_else(|| fe("`at` is required for the once kind".into()))? })
        }
        "daily" => {
            serde_json::json!({ "time": body.time.clone().ok_or_else(|| fe("`time` is required for the daily kind".into()))? })
        }
        "weekly" => serde_json::json!({
            "time": body.time.clone().ok_or_else(|| fe("`time` is required for the weekly kind".into()))?,
            "weekdays": body.weekdays.clone().ok_or_else(|| fe("`weekdays` is required for the weekly kind".into()))?,
        }),
        "monthly" => serde_json::json!({
            "time": body.time.clone().ok_or_else(|| fe("`time` is required for the monthly kind".into()))?,
            "day_of_month": body.day_of_month.ok_or_else(|| fe("`day_of_month` is required for the monthly kind".into()))?,
        }),
        "interval" => {
            let mut def = serde_json::Map::new();
            def.insert(
                "every_minutes".into(),
                serde_json::Value::from(body.every_minutes.ok_or_else(|| {
                    fe("`every_minutes` is required for the interval kind".into())
                })?),
            );
            if let Some(start) = &body.start_at {
                def.insert("start_at".into(), serde_json::Value::String(start.clone()));
            }
            serde_json::Value::Object(def)
        }
        other => {
            return Err(fe(format!(
                "unknown kind `{other}`; expected once, daily, weekly, monthly, or interval"
            )));
        }
    };
    let json_str = serde_json::to_string(&json).map_err(|e| AppError::internal(e.to_string()))?;
    Recurrence::parse_definition(&json_str).map_err(fe)?;
    Ok(json_str)
}

async fn put_schedule(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(rule_id): Path<String>,
    Json(body): Json<PutScheduleRequest>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.begin().await?;
    let (team_id, doc, role) = resolve_rule(&mut conn, &rule_id, &user.id).await?;
    require_manage_rules(role)?;
    if doc["archived"].as_bool().unwrap_or(false) {
        return Err(AppError::Conflict("archived rules are read-only".into()));
    }

    let definition = build_definition(&body)?;
    let tz = super::recurrence_timezone(&body.timezone).map_err(|e| {
        AppError::Validation(vec![FieldError::new(
            "timezone",
            e.to_string().replace(
                "stored schedule timezone invalid: ",
                "unknown IANA timezone: ",
            ),
        )])
    })?;
    let recurrence = Recurrence::parse_definition(&definition)
        .map_err(|m| AppError::Validation(vec![FieldError::new("definition", m)]))?;

    let now = crate::util::now_ms();
    // A `once` schedule must be in the future; recurring schedules start
    // from the next occurrence after now.
    let next_due = recurrence.next_after(tz, now).ok_or_else(|| {
        AppError::Validation(vec![FieldError::new(
            "at",
            "`at` must be in the future".to_string(),
        )])
    })?;

    // One schedule per rule: PUT replaces the definition atomically (CAS on
    // state via guarded update; a concurrently paused schedule stays
    // paused). Claimed schedules are preempted — the lease holder's fenced
    // update fails and retries next cycle.
    let mut args = Args::new();
    args.s(&definition)
        .s(&body.timezone)
        .i(next_due)
        .i(now)
        .s(&rule_id);
    let updated = conn
        .execute(
            "UPDATE automation_schedules SET definition = ?, timezone = ?, next_due_at = ?, \
             updated_at = ?, claim_token = NULL, worker_id = NULL, claimed_at = NULL, \
             lease_expires_at = NULL WHERE rule_id = ? AND state IN ('active', 'paused')",
            args,
        )
        .await?;
    if updated == 0 {
        let id = crate::util::new_id();
        let mut args = Args::new();
        args.s(&id)
            .s(&rule_id)
            .s(&team_id)
            .s(&definition)
            .s(&body.timezone)
            .i(next_due)
            .s(&user.id)
            .i(now)
            .i(now);
        conn.execute(
            "INSERT INTO automation_schedules (id, rule_id, team_id, definition, timezone, \
             state, next_due_at, created_by, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)",
            args,
        )
        .await?;
    }
    crate::activity::record(
        &mut conn,
        &team_id,
        None,
        None,
        Some(&user.id),
        "schedule_updated",
        None,
        None,
        Some(&format!(
            "schedule set to {} ({})",
            body.kind, body.timezone
        )),
    )
    .await?;
    conn.commit().await?;

    let mut conn = state.db.conn();
    let schedule = find_schedule(&mut conn, &rule_id, now)
        .await?
        .ok_or_else(|| AppError::internal("schedule vanished after put"))?;
    Ok(Json(schedule))
}

async fn delete_schedule(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(rule_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.begin().await?;
    let (team_id, _doc, role) = resolve_rule(&mut conn, &rule_id, &user.id).await?;
    require_manage_rules(role)?;
    let now = crate::util::now_ms();
    let mut args = Args::new();
    args.i(now).s(&rule_id);
    let affected = conn
        .execute(
            "UPDATE automation_schedules SET state = 'cancelled', next_due_at = NULL, \
             updated_at = ?, claim_token = NULL, worker_id = NULL, claimed_at = NULL, \
             lease_expires_at = NULL WHERE rule_id = ? AND state IN ('active', 'paused')",
            args,
        )
        .await?;
    if affected == 0 {
        return Err(AppError::NotFound("schedule not found"));
    }
    crate::activity::record(
        &mut conn,
        &team_id,
        None,
        None,
        Some(&user.id),
        "schedule_cancelled",
        None,
        None,
        Some("cancelled the automation schedule"),
    )
    .await?;
    conn.commit().await?;
    let mut conn = state.db.conn();
    Ok(Json(
        find_schedule(&mut conn, &rule_id, now)
            .await?
            .ok_or_else(|| AppError::internal("schedule vanished after delete"))?,
    ))
}

async fn set_paused(
    state: &AppState,
    user: &AuthedUser,
    rule_id: &str,
    paused: bool,
    event: &str,
    summary: &str,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.begin().await?;
    let (team_id, _doc, role) = resolve_rule(&mut conn, rule_id, &user.id).await?;
    require_manage_rules(role)?;
    let now = crate::util::now_ms();
    let target_state = if paused { "paused" } else { "active" };
    let mut args = Args::new();
    args.s(target_state).i(now).s(rule_id);
    let affected = conn
        .execute(
            "UPDATE automation_schedules SET state = ?, updated_at = ? \
             WHERE rule_id = ? AND state IN ('active', 'paused')",
            args,
        )
        .await?;
    if affected == 0 {
        return Err(AppError::NotFound("schedule not found"));
    }
    crate::activity::record(
        &mut conn,
        &team_id,
        None,
        None,
        Some(&user.id),
        event,
        None,
        None,
        Some(summary),
    )
    .await?;
    conn.commit().await?;
    let mut conn = state.db.conn();
    Ok(Json(
        find_schedule(&mut conn, rule_id, now)
            .await?
            .ok_or_else(|| AppError::internal("schedule vanished"))?,
    ))
}

async fn pause_schedule(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(rule_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    set_paused(
        &state,
        &user,
        &rule_id,
        true,
        "schedule_paused",
        "paused the schedule",
    )
    .await
}

async fn resume_schedule(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(rule_id): Path<String>,
) -> Result<Json<Value>, AppError> {
    set_paused(
        &state,
        &user,
        &rule_id,
        false,
        "schedule_resumed",
        "resumed the schedule",
    )
    .await
}

#[derive(Deserialize)]
pub struct OccurrencesQuery {
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub page_size: Option<u32>,
}

async fn list_occurrences(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(rule_id): Path<String>,
    Query(query): Query<OccurrencesQuery>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    let (team_id, _doc, role) = resolve_rule(&mut conn, &rule_id, &user.id).await?;
    require_history_access(role)?;
    let page = query.page.unwrap_or(1).max(1);
    let page_size = query.page_size.unwrap_or(25).clamp(1, 100);
    let offset = i64::from(page - 1) * i64::from(page_size);

    let mut args = Args::new();
    args.s(&team_id).s(&rule_id);
    let total = conn
        .fetch_optional(
            "SELECT COUNT(*) AS n FROM automation_schedule_occurrences \
             WHERE team_id = ? AND rule_id = ?",
            args,
        )
        .await?
        .map_or(0, |r| r.try_get::<i64, _>("n").unwrap_or(0));

    let mut args = Args::new();
    args.s(&team_id)
        .s(&rule_id)
        .i(i64::from(page_size))
        .i(offset);
    let rows = conn
        .fetch_all(
            "SELECT o.id, o.scheduled_at, o.state, o.skip_reason, o.rule_version, \
                    o.execution_id, o.materialized_at, o.fired_at \
             FROM automation_schedule_occurrences o \
             WHERE o.team_id = ? AND o.rule_id = ? \
             ORDER BY o.scheduled_at DESC LIMIT ? OFFSET ?",
            args,
        )
        .await?;
    let items = rows
        .iter()
        .map(|row| {
            Ok(serde_json::json!({
                "id": row.try_get::<String, _>("id")?,
                "scheduled_at": row.try_get::<i64, _>("scheduled_at")?,
                "state": row.try_get::<String, _>("state")?,
                "skip_reason": row.try_get::<Option<String>, _>("skip_reason")?,
                "rule_version": row.try_get::<i64, _>("rule_version")?,
                "execution_id": row.try_get::<Option<String>, _>("execution_id")?,
                "materialized_at": row.try_get::<i64, _>("materialized_at")?,
                "fired_at": row.try_get::<Option<i64>, _>("fired_at")?,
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
