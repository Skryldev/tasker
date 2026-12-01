//! Global search & advanced filtering (Phase 16 WS A1).
//!
//! Three surfaces, one shared filter model:
//!
//! 1. **Global search** (`GET /search`, `GET /search/tasks`) — authorized,
//!    cross-team lookup across tasks, projects, members, comments,
//!    attachments and development artifacts for the command palette and the
//!    search page. Guests see only what their grants reach; development
//!    artifacts stay member-only.
//! 2. **Advanced task filtering** (`POST /projects/{id}/tasks/query`) — a
//!    structured condition tree (AND/OR groups over whitelisted fields)
//!    compiled to *parameterized* SQL. User input is bound, never
//!    interpolated; the field/operator registry in [`compile_condition`] is
//!    the only place SQL fragments exist.
//! 3. **Saved views** (`/views`) — named, persisted filter trees with a
//!    personal or team-shared scope, default flag, column configuration,
//!    archive and duplicate.
//!
//! The filter registry deliberately mirrors `tasks::build_list_filters`
//! semantics (statuses, priorities, escaping, `ESCAPE '|'`) so both paths
//! behave identically. Custom-field conditions slot in later (WS D2) by
//! extending [`compile_condition`], not by a second engine.

use std::collections::HashMap;

use sqlx::Row;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::auth::AuthedUser;
use crate::db::{Args, Conn, map_unique_violation};
use crate::error::{AppError, FieldError};
use crate::state::AppState;
use crate::util;
use crate::{authorization, tasks, teams};

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/// Registered under `/api/v1` by `http::build_router`.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/search", get(global_search))
        .route("/search/tasks", get(search_tasks))
        .route("/views", get(list_views).post(create_view))
        .route(
            "/views/{view_id}",
            get(get_view).patch(update_view).delete(delete_view),
        )
        .route("/views/{view_id}/duplicate", post(duplicate_view))
        .route("/projects/{project_id}/tasks/query", post(query_tasks))
}

// ---------------------------------------------------------------------------
// Filter model
// ---------------------------------------------------------------------------

/// Maximum condition-tree nesting depth (groups of groups).
const MAX_FILTER_DEPTH: usize = 4;
/// Maximum total nodes (groups + conditions) per filter.
const MAX_FILTER_NODES: usize = 50;
/// Maximum values per multi-value operator.
const MAX_IN_VALUES: usize = 16;
/// Serialized size bounds (MySQL stores these as VARCHAR(4000)/VARCHAR(2000)).
const MAX_FILTER_JSON_CHARS: usize = 4_000;
/// Maximum length of a `contains` search term / global query.
const MAX_TEXT_TERM: usize = 200;

const GROUP_AND: &str = "and";
const GROUP_OR: &str = "or";

/// Whitelisted columns a saved view may pin (`columns_json`).
pub(crate) const VIEW_COLUMNS: [&str; 12] = [
    "title",
    "status",
    "priority",
    "assignee",
    "reporter",
    "labels",
    "due_date",
    "deadline",
    "created_at",
    "updated_at",
    "project",
    "progress",
];

/// A raw condition tree as submitted by the client. Shapes:
///
/// * group:  `{"kind":"group","op":"and","children":[...]}`
/// * leaf:   `{"kind":"condition","field":"status","operator":"in","value":["todo"]}`
///
/// Values stay [`Value`] here; type validation happens per field in
/// [`compile_condition`], so every value the SQL layer sees has already
/// passed a whitelist check.
#[derive(Debug, Deserialize)]
pub struct RawFilterNode {
    pub kind: String,
    #[serde(default)]
    pub op: Option<String>,
    #[serde(default)]
    pub children: Option<Vec<RawFilterNode>>,
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default)]
    pub operator: Option<String>,
    #[serde(default)]
    pub value: Option<Value>,
}

/// A bound filter value retained so the identical predicate set can be
/// re-bound for COUNT and page queries (mirrors `tasks::FilterValue`).
enum FVal {
    S(String),
    I(i64),
}

/// Compile a raw filter tree into a WHERE fragment over the `tasks` alias
/// `t` plus its bound values. Fails closed: unknown fields/operators/values
/// and oversized trees are validation errors, never silently ignored.
fn compile_filter(
    raw: &RawFilterNode,
    depth: usize,
    node_count: &mut usize,
    values: &mut Vec<FVal>,
) -> Result<String, AppError> {
    *node_count += 1;
    if *node_count > MAX_FILTER_NODES {
        return Err(field_err("filter", "filter has too many conditions"));
    }
    if depth > MAX_FILTER_DEPTH {
        return Err(field_err("filter", "filter is nested too deeply"));
    }
    match raw.kind.as_str() {
        "group" => {
            let op = raw.op.as_deref().unwrap_or(GROUP_AND);
            if op != GROUP_AND && op != GROUP_OR {
                return Err(field_err("filter.op", "group op must be `and` or `or`"));
            }
            let children = raw.children.as_deref().unwrap_or(&[]);
            if children.is_empty() {
                return Err(field_err("filter.children", "group must have children"));
            }
            let mut parts = Vec::with_capacity(children.len());
            for child in children {
                parts.push(compile_filter(child, depth + 1, node_count, values)?);
            }
            let joiner = if op == GROUP_AND { " AND " } else { " OR " };
            Ok(format!("({})", parts.join(joiner)))
        }
        "condition" => compile_condition(raw, values),
        other => Err(field_err(
            "filter.kind",
            format!("unknown filter node kind `{other}`"),
        )),
    }
}

/// Compile one whitelisted condition. Every SQL fragment here is a constant
/// string; only validated values are bound.
fn compile_condition(raw: &RawFilterNode, values: &mut Vec<FVal>) -> Result<String, AppError> {
    let field = raw.field.as_deref().unwrap_or("");
    let operator = raw.operator.as_deref().unwrap_or("");
    let value = raw.value.as_ref().unwrap_or(&Value::Null);

    match (field, operator) {
        // Enum membership -----------------------------------------------------
        ("status", "in" | "not_in") => {
            let vals = string_values(value, MAX_IN_VALUES)?;
            if vals.is_empty() {
                return Err(field_err(
                    "filter.value",
                    "status filter needs at least one value",
                ));
            }
            for v in &vals {
                tasks::validate_status(v)?;
            }
            let (sql, bound) = in_clause("t.status", &vals, operator == "not_in");
            values.extend(bound);
            Ok(sql)
        }
        ("priority", "in" | "not_in") => {
            let vals = string_values(value, MAX_IN_VALUES)?;
            if vals.is_empty() {
                return Err(field_err(
                    "filter.value",
                    "priority filter needs at least one value",
                ));
            }
            for v in &vals {
                tasks::validate_priority(v)?;
            }
            let (sql, bound) = in_clause("t.priority", &vals, operator == "not_in");
            values.extend(bound);
            Ok(sql)
        }
        // User reference ------------------------------------------------------
        ("assignee_id" | "reporter_id", "is" | "is_not") => {
            let column = user_column(field);
            let v = single_string(value)?;
            values.push(FVal::S(v));
            Ok(if operator == "is" {
                format!("{column} = ?")
            } else {
                // "not X" includes unassigned: the literal set complement
                // within the column's domain.
                format!("({column} IS NULL OR {column} <> ?)")
            })
        }
        ("assignee_id" | "reporter_id", "is_empty" | "is_not_empty") => {
            let column = user_column(field);
            Ok(if operator == "is_empty" {
                format!("{column} IS NULL")
            } else {
                format!("{column} IS NOT NULL")
            })
        }
        // Labels --------------------------------------------------------------
        ("label_id", "has_any" | "has_none") => {
            let vals = string_values(value, MAX_IN_VALUES)?;
            if vals.is_empty() {
                return Err(field_err(
                    "filter.value",
                    "label filter needs at least one value",
                ));
            }
            let placeholders = vec!["?"; vals.len()].join(", ");
            values.extend(vals.into_iter().map(FVal::S));
            let exists = format!(
                "SELECT 1 FROM task_labels tl WHERE tl.task_id = t.id AND tl.label_id IN ({placeholders})"
            );
            Ok(if operator == "has_any" {
                format!("EXISTS ({exists})")
            } else {
                format!("NOT EXISTS ({exists})")
            })
        }
        // Dates (ISO calendar days, lexicographic = chronological) ------------
        ("due_date" | "deadline", "on_or_after" | "on_or_before" | "between") => {
            let column = date_column(field);
            let dates = date_values(value, operator)?;
            match operator {
                "on_or_after" => {
                    values.push(FVal::S(dates[0].clone()));
                    Ok(format!("{column} IS NOT NULL AND {column} >= ?"))
                }
                "on_or_before" => {
                    values.push(FVal::S(dates[0].clone()));
                    Ok(format!("{column} IS NOT NULL AND {column} <= ?"))
                }
                _ => {
                    values.push(FVal::S(dates[0].clone()));
                    values.push(FVal::S(dates[1].clone()));
                    Ok(format!(
                        "{column} IS NOT NULL AND {column} >= ? AND {column} <= ?"
                    ))
                }
            }
        }
        ("due_date" | "deadline", "is_empty" | "is_not_empty") => {
            let column = date_column(field);
            Ok(if operator == "is_empty" {
                format!("{column} IS NULL")
            } else {
                format!("{column} IS NOT NULL")
            })
        }
        // created_at is epoch-ms: ISO day bounds convert to ms ranges.
        ("created_at", "on_or_after" | "on_or_before" | "between") => {
            let dates = date_values(value, operator)?;
            match operator {
                "on_or_after" => {
                    values.push(FVal::I(date_to_epoch_ms(&dates[0])?));
                    Ok("t.created_at >= ?".to_string())
                }
                "on_or_before" => {
                    // Inclusive of the whole last day: bound at its final ms.
                    values.push(FVal::I(date_to_epoch_ms(&next_day(&dates[0]))? - 1));
                    Ok("t.created_at <= ?".to_string())
                }
                _ => {
                    values.push(FVal::I(date_to_epoch_ms(&dates[0])?));
                    values.push(FVal::I(date_to_epoch_ms(&next_day(&dates[1]))? - 1));
                    Ok("t.created_at >= ? AND t.created_at <= ?".to_string())
                }
            }
        }
        // Free text -----------------------------------------------------------
        ("title" | "description", "contains" | "not_contains") => {
            let term = single_string(value)?;
            let term = term.trim();
            if term.is_empty() {
                return Err(field_err(
                    "filter.value",
                    "text filter needs a non-empty term",
                ));
            }
            if term.chars().count() > MAX_TEXT_TERM {
                return Err(field_err("filter.value", "text term is too long"));
            }
            let column = if field == "title" {
                "t.title"
            } else {
                "t.description"
            };
            let pattern = format!("%{}%", util::escape_like(&term.to_lowercase()));
            values.push(FVal::S(pattern));
            let predicate = format!("LOWER(COALESCE({column}, '')) LIKE ? ESCAPE '|'");
            Ok(if operator == "not_contains" {
                format!("NOT ({predicate})")
            } else {
                predicate
            })
        }
        // Overdue flag --------------------------------------------------------
        ("overdue", "is") => {
            let flag = value
                .as_bool()
                .ok_or_else(|| field_err("filter.value", "overdue filter expects true or false"))?;
            let today = util::parse_today_iso();
            let open = "('closed', 'resolved')";
            if flag {
                values.push(FVal::S(today));
                Ok(format!(
                    "(t.due_date IS NOT NULL AND t.due_date < ? AND t.status NOT IN {open})"
                ))
            } else {
                values.push(FVal::S(today));
                Ok(format!(
                    "(t.due_date IS NULL OR t.due_date >= ? OR t.status IN {open})"
                ))
            }
        }
        (f, o) => Err(field_err(
            "filter.field",
            format!("unsupported combination field=`{f}` operator=`{o}`"),
        )),
    }
}

fn user_column(field: &str) -> &'static str {
    if field == "assignee_id" {
        "t.assignee_id"
    } else {
        "t.reporter_id"
    }
}

fn date_column(field: &str) -> &'static str {
    if field == "due_date" {
        "t.due_date"
    } else {
        "t.deadline"
    }
}

/// `col IN (…)`, or the negated form which also matches NULL rows.
fn in_clause(column: &str, vals: &[String], negate: bool) -> (String, Vec<FVal>) {
    let placeholders = vec!["?"; vals.len()].join(", ");
    let bound: Vec<FVal> = vals.iter().cloned().map(FVal::S).collect();
    let core = format!("{column} IN ({placeholders})");
    let sql = if negate {
        format!("({column} IS NULL OR NOT {core})")
    } else {
        core
    };
    (sql, bound)
}

fn string_values(value: &Value, max: usize) -> Result<Vec<String>, AppError> {
    let raw = match value {
        Value::Array(items) => items.clone(),
        Value::String(s) => vec![Value::String(s.clone())],
        _ => return Err(field_err("filter.value", "expected an array of strings")),
    };
    if raw.len() > max {
        return Err(field_err("filter.value", "too many values"));
    }
    raw.into_iter()
        .map(|v| {
            v.as_str()
                .map(str::to_string)
                .ok_or_else(|| field_err("filter.value", "expected an array of strings"))
        })
        .collect()
}

fn single_string(value: &Value) -> Result<String, AppError> {
    value
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| field_err("filter.value", "expected a string"))
}

/// Validate + normalize ISO date values for a date operator.
fn date_values(value: &Value, operator: &str) -> Result<Vec<String>, AppError> {
    let raw = match value {
        Value::Array(items) => items.clone(),
        Value::String(s) => vec![Value::String(s.clone())],
        _ => return Err(field_err("filter.value", "expected a date or [start, end]")),
    };
    let expected = if operator == "between" { 2 } else { 1 };
    if raw.len() != expected {
        return Err(field_err(
            "filter.value",
            if operator == "between" {
                "between expects [start, end]"
            } else {
                "expected a single date"
            },
        ));
    }
    raw.into_iter()
        .map(|v| {
            let s = v
                .as_str()
                .ok_or_else(|| field_err("filter.value", "expected a date string"))?;
            util::parse_iso_date(s)
                .map(|_| s.to_string())
                .map_err(|e| field_err("filter.value", e))
        })
        .collect()
}

/// `YYYY-MM-DD` (UTC midnight) → epoch milliseconds.
fn date_to_epoch_ms(iso: &str) -> Result<i64, AppError> {
    let date = util::parse_iso_date(iso).map_err(|e| field_err("filter.value", e))?;
    // Unix epoch (1970-01-01) is Julian day 2440588.
    let days = i64::from(date.to_julian_day() - 2_440_588);
    days.checked_mul(86_400_000)
        .ok_or_else(|| AppError::BadRequest("date out of range".into()))
}

fn next_day(iso: &str) -> String {
    let date = util::parse_iso_date(iso)
        .unwrap_or_else(|_| util::parse_iso_date("1970-01-01").expect("static date parses"));
    let next = date.checked_add(time::Duration::days(1)).unwrap_or(date);
    format!(
        "{:04}-{:02}-{:02}",
        next.year(),
        u8::from(next.month()),
        next.day()
    )
}

fn field_err(field: &str, message: impl Into<String>) -> AppError {
    AppError::Validation(vec![FieldError::new(field, message)])
}

/// Compile-check helper shared by saved-view writes: parse + validate +
/// build SQL (values discarded), so a filter that cannot compile is never
/// persisted.
pub(crate) fn validate_filter_tree(filter: &Value) -> Result<(), AppError> {
    let raw: RawFilterNode = serde_json::from_value(filter.clone()).map_err(|_| {
        field_err(
            "filter",
            "filter must be a condition tree (kind group/condition)",
        )
    })?;
    let mut values = Vec::new();
    let mut node_count = 0usize;
    compile_filter(&raw, 0, &mut node_count, &mut values).map(|_| ())
}

// ---------------------------------------------------------------------------
// Saved views
// ---------------------------------------------------------------------------

/// A saved view (API shape).
#[derive(Debug, Clone, Serialize)]
pub struct SavedView {
    pub id: String,
    pub team_id: String,
    pub owner_id: String,
    pub name: String,
    pub scope: String,
    pub filter: Value,
    pub sort: Option<String>,
    pub order_dir: Option<String>,
    pub columns: Option<Vec<String>>,
    pub is_default: bool,
    pub archived_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Deserialize)]
pub struct CreateViewBody {
    pub team_id: String,
    pub name: String,
    #[serde(default = "default_scope")]
    pub scope: String,
    pub filter: Value,
    #[serde(default)]
    pub sort: Option<String>,
    #[serde(default)]
    pub order_dir: Option<String>,
    #[serde(default)]
    pub columns: Option<Vec<String>>,
    #[serde(default)]
    pub is_default: bool,
}

fn default_scope() -> String {
    "personal".to_string()
}

#[derive(Deserialize)]
pub struct UpdateViewBody {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub filter: Option<Value>,
    /// Double option: absent = keep; null = clear.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub sort: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub order_dir: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub columns: Option<Option<Vec<String>>>,
    #[serde(default)]
    pub is_default: Option<bool>,
    #[serde(default)]
    pub archived: Option<bool>,
}

/// Standard `Option<Option<T>>` deserialization (distinguishes null from
/// absent so PATCH can clear optional fields). The nested option is the
/// canonical serde shape for tri-state PATCH fields; clippy's general
/// dislike of it does not apply here.
#[allow(clippy::option_option)]
fn deserialize_double_option<'de, T, D>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    serde_untagged_optional(de)
}

#[allow(clippy::option_option)]
fn serde_untagged_optional<'de, T, D>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    let v = Option::<serde_json::Value>::deserialize(de)?;
    match v {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(inner) => T::deserialize(inner)
            .map(|t| Some(Some(t)))
            .map_err(serde::de::Error::custom),
    }
}

#[derive(Deserialize)]
pub struct ListViewsQuery {
    pub team_id: String,
    #[serde(default)]
    pub include_archived: Option<bool>,
}

/// Validated view payload ready to persist.
struct ValidatedView {
    name: String,
    scope: String,
    filter_json: String,
    sort: Option<String>,
    order_dir: Option<String>,
    columns_json: Option<String>,
}

/// Shared validation for create/patch: name bounds, scope whitelist,
/// filter compilability (never persist a filter that cannot compile) and
/// column-key whitelisting.
fn validate_view_fields(
    name: &str,
    scope: &str,
    filter: &Value,
    sort: Option<&str>,
    order_dir: Option<&str>,
    columns: Option<&[String]>,
) -> Result<ValidatedView, AppError> {
    let mut errors: Vec<FieldError> = Vec::new();
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 120 {
        errors.push(FieldError::new("name", "name must be 1-120 characters"));
    }
    if scope != "personal" && scope != "team" {
        errors.push(FieldError::new("scope", "scope must be personal or team"));
    }
    let sort = sort.map(str::trim).filter(|s| !s.is_empty());
    if let Some(s) = sort
        && tasks::sort_expression(Some(s)).is_err()
    {
        errors.push(FieldError::new("sort", "unknown sort field"));
    }
    let order_dir = order_dir.map(str::trim).filter(|s| !s.is_empty());
    if let Some(d) = order_dir
        && d != "asc"
        && d != "desc"
    {
        errors.push(FieldError::new(
            "order_dir",
            "order_dir must be asc or desc",
        ));
    }
    let columns_json = match columns {
        None => None,
        Some(cols) => {
            let mut seen: Vec<String> = Vec::new();
            for c in cols {
                if !VIEW_COLUMNS.contains(&c.as_str()) {
                    errors.push(FieldError::new("columns", format!("unknown column `{c}`")));
                }
                if !seen.contains(c) {
                    seen.push(c.clone());
                }
            }
            if seen.is_empty() && !cols.is_empty() {
                errors.push(FieldError::new("columns", "columns cannot be empty"));
            }
            Some(serde_json::to_string(&seen).unwrap_or_default())
        }
    };

    let filter_json = serde_json::to_string(filter).unwrap_or_default();
    if filter_json.chars().count() > MAX_FILTER_JSON_CHARS {
        errors.push(FieldError::new("filter", "filter is too large"));
    }
    if let Err(AppError::Validation(fields)) = validate_filter_tree(filter) {
        errors.extend(fields);
    }

    if !errors.is_empty() {
        return Err(AppError::Validation(errors));
    }
    Ok(ValidatedView {
        name: name.to_string(),
        scope: scope.to_string(),
        filter_json,
        sort: sort.map(str::to_string),
        order_dir: order_dir.map(str::to_string),
        columns_json,
    })
}

/// Map a `saved_views` row to its API shape (parses stored JSON defensively).
fn row_to_view(row: &sqlx::any::AnyRow) -> Result<SavedView, AppError> {
    let filter_json: String = row.try_get("filter_json")?;
    let filter: Value = serde_json::from_str(&filter_json).unwrap_or(Value::Null);
    let columns = row
        .try_get::<Option<String>, _>("columns_json")?
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok());
    let is_default: i64 = row.try_get("is_default")?;
    Ok(SavedView {
        id: row.try_get("id")?,
        team_id: row.try_get("team_id")?,
        owner_id: row.try_get("owner_id")?,
        name: row.try_get("name")?,
        scope: row.try_get("scope")?,
        filter,
        sort: row.try_get("sort")?,
        order_dir: row.try_get("order_dir")?,
        columns,
        is_default: is_default != 0,
        archived_at: row.try_get("archived_at")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

const VIEW_SELECT: &str = "SELECT id, team_id, owner_id, name, scope, filter_json, sort, \
     order_dir, columns_json, is_default, archived_at, created_at, updated_at \
     FROM saved_views";

async fn create_view(
    State(state): State<AppState>,
    user: AuthedUser,
    Json(body): Json<CreateViewBody>,
) -> Result<(StatusCode, Json<SavedView>), AppError> {
    let mut conn = state.db.conn();
    teams::require_membership(&mut conn, &body.team_id, &user.id).await?;
    let validated = validate_view_fields(
        &body.name,
        &body.scope,
        &body.filter,
        body.sort.as_deref(),
        body.order_dir.as_deref(),
        body.columns.as_deref(),
    )?;

    let id = util::new_id();
    let now = util::now_ms();
    let mut tx = state.db.begin().await?;
    let mut args = Args::new();
    args.s(&id)
        .s(&body.team_id)
        .s(&user.id)
        .s(&validated.name)
        .s(&validated.scope)
        .s(&validated.filter_json)
        .opt_s(validated.sort.as_deref())
        .opt_s(validated.order_dir.as_deref())
        .opt_s(validated.columns_json.as_deref())
        .b(body.is_default)
        .i(now)
        .i(now);
    tx.execute(
        "INSERT INTO saved_views (id, team_id, owner_id, name, scope, filter_json, sort, \
         order_dir, columns_json, is_default, archived_at, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
        args,
    )
    .await
    .map_err(|e| map_unique_violation(e, "a view with this name already exists".to_string()))?;
    if body.is_default {
        clear_other_defaults(&mut tx, &body.team_id, &user.id, &id).await?;
    }
    tx.commit().await?;

    let view = load_view(&mut conn, &id).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

/// At most one default per (owner, team): demote every other default.
async fn clear_other_defaults(
    conn: &mut Conn<'_>,
    team_id: &str,
    owner_id: &str,
    keep_id: &str,
) -> Result<(), AppError> {
    let mut args = Args::new();
    args.i(util::now_ms()).s(team_id).s(owner_id).s(keep_id);
    conn.execute(
        "UPDATE saved_views SET is_default = FALSE, updated_at = ? \
         WHERE team_id = ? AND owner_id = ? AND id <> ? AND is_default = TRUE",
        args,
    )
    .await?;
    Ok(())
}

async fn load_view(conn: &mut Conn<'_>, id: &str) -> Result<SavedView, AppError> {
    let mut args = Args::new();
    args.s(id);
    let row = conn
        .fetch_optional(&format!("{VIEW_SELECT} WHERE id = ?"), args)
        .await?
        .ok_or(AppError::NotFound("view not found"))?;
    row_to_view(&row)
}

/// Resolve a view + the caller's relation to it. Members only: saved views
/// are a team-member feature; guests receive the standard 404.
/// Visibility: own rows always; team-scope rows for teammates. Edit rights:
/// owner always; `ManageProjects` holders for team-scope rows.
async fn require_view_access(
    conn: &mut Conn<'_>,
    view_id: &str,
    user_id: &str,
    for_edit: bool,
) -> Result<(SavedView, bool), AppError> {
    let view = load_view(conn, view_id).await?;
    let membership = teams::require_membership(conn, &view.team_id, user_id).await?;
    let is_owner = view.owner_id == user_id;
    if for_edit {
        let can_edit = is_owner
            || (view.scope == "team"
                && membership
                    .role
                    .can(authorization::Capability::ManageProjects));
        if !can_edit {
            return Err(AppError::NotFound("view not found"));
        }
    } else if !is_owner && view.scope != "team" {
        return Err(AppError::NotFound("view not found"));
    }
    Ok((view, is_owner))
}

async fn list_views(
    State(state): State<AppState>,
    user: AuthedUser,
    Query(query): Query<ListViewsQuery>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    teams::require_membership(&mut conn, &query.team_id, &user.id).await?;
    // Own rows (both scopes) + teammates' team-scope rows. Archived rows are
    // excluded unless explicitly requested (restore flow).
    let archived_clause = if query.include_archived.unwrap_or(false) {
        ""
    } else {
        " AND archived_at IS NULL"
    };
    let sql = format!(
        "{VIEW_SELECT} \
         WHERE team_id = ? AND (owner_id = ? OR scope = 'team'){archived_clause} \
         ORDER BY is_default DESC, updated_at DESC, id ASC"
    );
    let mut args = Args::new();
    args.s(&query.team_id).s(&user.id);
    let rows = conn.fetch_all(&sql, args).await?;
    let items = rows
        .iter()
        .map(row_to_view)
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(Json(serde_json::json!({ "items": items })))
}

async fn get_view(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(view_id): Path<String>,
) -> Result<Json<SavedView>, AppError> {
    let mut conn = state.db.conn();
    let (view, _) = require_view_access(&mut conn, &view_id, &user.id, false).await?;
    Ok(Json(view))
}

async fn update_view(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(view_id): Path<String>,
    Json(body): Json<UpdateViewBody>,
) -> Result<Json<SavedView>, AppError> {
    let mut conn = state.db.conn();
    let (existing, is_owner) = require_view_access(&mut conn, &view_id, &user.id, true).await?;

    // Scope changes are owner-only: demoting a teammate's team view to
    // personal would silently hide it from the team.
    if body.scope.is_some() && !is_owner {
        return Err(AppError::NotFound("view not found"));
    }

    // Only touched fields are written; `filter` must compile when present.
    let name = body.name.clone().unwrap_or_else(|| existing.name.clone());
    let scope = body.scope.clone().unwrap_or_else(|| existing.scope.clone());
    let filter_value = body
        .filter
        .clone()
        .unwrap_or_else(|| existing.filter.clone());
    let sort = match &body.sort {
        Some(v) => v.clone(),
        None => existing.sort.clone(),
    };
    let order_dir = match &body.order_dir {
        Some(v) => v.clone(),
        None => existing.order_dir.clone(),
    };
    let columns = match &body.columns {
        Some(v) => v.clone(),
        None => existing.columns.clone(),
    };
    let validated = validate_view_fields(
        &name,
        &scope,
        &filter_value,
        sort.as_deref(),
        order_dir.as_deref(),
        columns.as_deref(),
    )?;

    let now = util::now_ms();
    let mut tx = state.db.begin().await?;
    let mut args = Args::new();
    args.s(&validated.name)
        .s(&validated.scope)
        .s(&validated.filter_json)
        .opt_s(validated.sort.as_deref())
        .opt_s(validated.order_dir.as_deref())
        .opt_s(validated.columns_json.as_deref())
        .i(now)
        .s(&view_id);
    tx.execute(
        "UPDATE saved_views SET name = ?, scope = ?, filter_json = ?, sort = ?, \
         order_dir = ?, columns_json = ?, updated_at = ? WHERE id = ?",
        args,
    )
    .await
    .map_err(|e| map_unique_violation(e, "a view with this name already exists".to_string()))?;
    match body.archived {
        Some(true) => {
            let mut a = Args::new();
            a.i(now).s(&view_id);
            tx.execute(
                "UPDATE saved_views SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
                a,
            )
            .await?;
        }
        Some(false) => {
            let mut a = Args::new();
            a.s(&view_id);
            tx.execute("UPDATE saved_views SET archived_at = NULL WHERE id = ?", a)
                .await?;
        }
        None => {}
    }
    match body.is_default {
        Some(true) => {
            clear_other_defaults(&mut tx, &existing.team_id, &existing.owner_id, &view_id).await?;
            let mut a = Args::new();
            a.i(now).s(&view_id);
            tx.execute(
                "UPDATE saved_views SET is_default = TRUE, updated_at = ? WHERE id = ?",
                a,
            )
            .await?;
        }
        Some(false) => {
            let mut a = Args::new();
            a.i(now).s(&view_id);
            tx.execute(
                "UPDATE saved_views SET is_default = FALSE, updated_at = ? WHERE id = ?",
                a,
            )
            .await?;
        }
        None => {}
    }
    tx.commit().await?;

    let view = load_view(&mut conn, &view_id).await?;
    Ok(Json(view))
}

async fn delete_view(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(view_id): Path<String>,
) -> Result<StatusCode, AppError> {
    let mut conn = state.db.conn();
    require_view_access(&mut conn, &view_id, &user.id, true).await?;
    let mut args = Args::new();
    args.s(&view_id);
    conn.execute("DELETE FROM saved_views WHERE id = ?", args)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Insert a duplicated view row (used by `duplicate_view` and its
/// collision-retry).
#[allow(clippy::too_many_arguments)]
async fn insert_view_copy(
    conn: &mut Conn<'_>,
    id: &str,
    team_id: &str,
    owner_id: &str,
    name: &str,
    filter_json: &str,
    sort: Option<&str>,
    order_dir: Option<&str>,
    columns_json: Option<&str>,
    now: i64,
) -> Result<(), AppError> {
    let mut args = Args::new();
    args.s(id)
        .s(team_id)
        .s(owner_id)
        .s(name)
        .s("personal")
        .s(filter_json)
        .opt_s(sort)
        .opt_s(order_dir)
        .opt_s(columns_json)
        .b(false)
        .i(now)
        .i(now);
    conn.execute(
        "INSERT INTO saved_views (id, team_id, owner_id, name, scope, filter_json, \
         sort, order_dir, columns_json, is_default, archived_at, created_at, \
         updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
        args,
    )
    .await
    .map_err(|e| map_unique_violation(e, "could not create the copy".to_string()))?;
    Ok(())
}

/// Duplicate a view: the copy belongs to the duplicator with `personal`
/// scope (a safe default — sharing is an explicit act), name suffixed
/// " (copy)", never the default.
async fn duplicate_view(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(view_id): Path<String>,
) -> Result<(StatusCode, Json<SavedView>), AppError> {
    let mut conn = state.db.conn();
    let (existing, _) = require_view_access(&mut conn, &view_id, &user.id, false).await?;

    let mut name = format!("{} (copy)", existing.name);
    if name.chars().count() > 120 {
        name = name.chars().take(120).collect();
    }
    let columns_json = existing
        .columns
        .as_ref()
        .map(|c| serde_json::to_string(c).unwrap_or_default());
    let id = util::new_id();
    let now = util::now_ms();
    let filter_json = serde_json::to_string(&existing.filter).unwrap_or_default();

    // "name (copy)" may collide: resolve with a second attempt suffixed by
    // a discriminator instead of surfacing a 409 for a duplication action.
    let first = insert_view_copy(
        &mut conn,
        &id,
        &existing.team_id,
        &user.id,
        &name,
        &filter_json,
        existing.sort.as_deref(),
        existing.order_dir.as_deref(),
        columns_json.as_deref(),
        now,
    )
    .await;
    if let Err(AppError::Conflict(_)) = &first {
        let discriminated = format!("{name} · {}", util::now_ms());
        insert_view_copy(
            &mut conn,
            &id,
            &existing.team_id,
            &user.id,
            &discriminated,
            &filter_json,
            existing.sort.as_deref(),
            existing.order_dir.as_deref(),
            columns_json.as_deref(),
            now,
        )
        .await?;
    } else {
        first?;
    }

    let view = load_view(&mut conn, &id).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

// ---------------------------------------------------------------------------
// Search scope resolution
// ---------------------------------------------------------------------------

/// The project set a caller may search, resolved server-side from
/// membership rows and guest grants. Guests never reach development
/// artifacts or member search; their comment hits stay behind
/// `guest_visible`.
struct SearchScope {
    /// Teams where the caller is a full member.
    member_teams: Vec<String>,
    /// Projects reachable through any authorization path with full task
    /// visibility (members: every non-deleted project of their teams).
    projects: Vec<String>,
    /// Projects where the caller only sees their own assigned tasks
    /// (`view_task_own` without a broader view grant).
    own_only_projects: Vec<String>,
    /// Teams where a guest holds `view_project_list` (project *name* search
    /// only — tasks stay gated per project).
    project_list_teams: Vec<String>,
    is_guest_only: bool,
}

/// Fetch live (non-deleted, non-archived) project ids from a candidate set.
async fn live_projects(conn: &mut Conn<'_>, ids: &[String]) -> Result<Vec<String>, AppError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut args = Args::new();
    let placeholders = {
        for id in ids {
            args.s(id.clone());
        }
        vec!["?"; ids.len()].join(", ")
    };
    let rows = conn
        .fetch_all(
            &format!(
                "SELECT id FROM projects WHERE id IN ({placeholders}) \
                 AND deleted_at IS NULL"
            ),
            args,
        )
        .await?;
    Ok(rows
        .iter()
        .filter_map(|r| r.try_get::<String, _>("id").ok())
        .collect())
}

/// Resolve the search scope. Members: all live projects of their member
/// teams. Guests (no membership anywhere): Phase-3 viewer rows + project-
/// scoped view grants, split into full and own-only visibility.
async fn resolve_scope(conn: &mut Conn<'_>, user_id: &str) -> Result<SearchScope, AppError> {
    let mut args = Args::new();
    args.s(user_id);
    let member_team_rows = conn
        .fetch_all("SELECT team_id FROM team_members WHERE user_id = ?", args)
        .await?;
    let member_teams: Vec<String> = member_team_rows
        .iter()
        .filter_map(|r| r.try_get("team_id").ok())
        .collect();

    if !member_teams.is_empty() {
        let mut projects = Vec::new();
        for team in &member_teams {
            let mut a = Args::new();
            a.s(team);
            let rows = conn
                .fetch_all(
                    "SELECT id FROM projects WHERE team_id = ? \
                     AND deleted_at IS NULL",
                    a,
                )
                .await?;
            for r in rows {
                if let Ok(id) = r.try_get::<String, _>("id") {
                    projects.push(id);
                }
            }
        }
        return Ok(SearchScope {
            member_teams,
            projects,
            own_only_projects: Vec::new(),
            project_list_teams: Vec::new(),
            is_guest_only: false,
        });
    }

    // Guest-only caller. Phase-3 project viewers: full read.
    let mut args = Args::new();
    args.s(user_id);
    let viewer_rows = conn
        .fetch_all(
            "SELECT p.id FROM project_members pm \
             JOIN projects p ON p.id = pm.project_id \
             WHERE pm.user_id = ? AND p.deleted_at IS NULL",
            args,
        )
        .await?;
    let mut projects: Vec<String> = viewer_rows
        .iter()
        .filter_map(|r| r.try_get("id").ok())
        .collect();

    // Team guests: project-scoped view grants, split by breadth. A grant of
    // any broader surface makes the project fully visible; a project only
    // carrying `view_task_own` exposes the caller's assigned subset.
    let mut args = Args::new();
    args.s(user_id);
    let grant_rows = conn
        .fetch_all(
            "SELECT tgp.scope_id, \
                    MAX(CASE WHEN tgp.permission IN ('view_project', 'view_project_tasks', \
                        'view_project_board', 'view_project_timeline', 'view_task') \
                    THEN 1 ELSE 0 END) AS broader, \
                    MAX(CASE WHEN tgp.permission = 'view_task_own' THEN 1 ELSE 0 END) AS own \
             FROM team_guest_permissions tgp \
             JOIN team_guests tg ON tg.id = tgp.guest_id \
             WHERE tg.user_id = ? AND tg.revoked_at IS NULL \
               AND tgp.scope_type = 'project' \
               AND tgp.permission IN ('view_project', 'view_project_tasks', \
                   'view_project_board', 'view_project_timeline', 'view_task', \
                   'view_task_own') \
             GROUP BY tgp.scope_id",
            args,
        )
        .await?;
    let mut own_only_candidates: Vec<String> = Vec::new();
    for r in &grant_rows {
        let Ok(id) = r.try_get::<String, _>("scope_id") else {
            continue;
        };
        let broader: i64 = r.try_get("broader").unwrap_or(0);
        let own: i64 = r.try_get("own").unwrap_or(0);
        if broader == 1 && !projects.contains(&id) {
            projects.push(id);
        } else if broader == 0 && own == 1 && !projects.contains(&id) {
            own_only_candidates.push(id);
        }
    }
    let own_only_projects = live_projects(conn, &own_only_candidates).await?;

    // Team-scoped `view_project_list` grants: project *name* search only.
    let mut args = Args::new();
    args.s(user_id);
    let list_rows = conn
        .fetch_all(
            "SELECT DISTINCT tg.team_id FROM team_guests tg \
             JOIN team_guest_permissions tgp ON tgp.guest_id = tg.id \
             WHERE tg.user_id = ? AND tg.revoked_at IS NULL \
               AND tgp.permission = 'view_project_list' AND tgp.scope_type = 'team'",
            args,
        )
        .await?;
    let project_list_teams: Vec<String> = list_rows
        .iter()
        .filter_map(|r| r.try_get("team_id").ok())
        .collect();

    Ok(SearchScope {
        member_teams: Vec::new(),
        projects,
        own_only_projects,
        project_list_teams,
        is_guest_only: true,
    })
}

/// Compose a bounded LIKE pattern with the shared escape convention.
fn like_pattern(q: &str) -> String {
    format!("%{}%", util::escape_like(&q.trim().to_lowercase()))
}

/// Bind an id list into the deferred value list (compiled-filter path),
/// returning the placeholders fragment.
fn bind_id_list_fvals(values: &mut Vec<FVal>, ids: &[String]) -> String {
    for id in ids {
        values.push(FVal::S(id.clone()));
    }
    vec!["?"; ids.len()].join(", ")
}

fn bind_fvals(args: &mut Args<'_>, values: &[FVal]) {
    for v in values {
        match v {
            FVal::S(s) => {
                args.s(s.clone());
            }
            FVal::I(i) => {
                args.i(*i);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Global search
// ---------------------------------------------------------------------------

const SEARCH_TYPES: [&str; 6] = [
    "tasks",
    "projects",
    "users",
    "comments",
    "attachments",
    "artifacts",
];

/// Top hits per group for the palette; deeper task search uses
/// `GET /search/tasks`.
const QUICK_RESULTS_PER_GROUP: i64 = 8;

#[derive(Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: Option<String>,
    /// CSV subset of `tasks,projects,users,comments,attachments,artifacts`.
    #[serde(default)]
    pub types: Option<String>,
}

async fn global_search(
    State(state): State<AppState>,
    user: AuthedUser,
    Query(query): Query<SearchQuery>,
) -> Result<Json<Value>, AppError> {
    let q = query.q.as_deref().map_or("", str::trim);
    if q.is_empty() {
        return Err(field_err("q", "q is required"));
    }
    if q.chars().count() > MAX_TEXT_TERM {
        return Err(field_err("q", "q must be at most 200 characters"));
    }
    let types = match query.types.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            tasks::csv_filter(Some(&raw.to_string()), &SEARCH_TYPES, "types")?
        }
        _ => Vec::new(),
    };

    let mut conn = state.db.conn();
    let scope = resolve_scope(&mut conn, &user.id).await?;
    let mut response = serde_json::json!({
        "query": q,
        "tasks": { "items": [], "total": 0 },
        "projects": { "items": [] },
        "users": { "items": [] },
        "comments": { "items": [] },
        "attachments": { "items": [] },
        "artifacts": { "items": [] },
    });
    if scope.projects.is_empty()
        && scope.own_only_projects.is_empty()
        && scope.project_list_teams.is_empty()
    {
        return Ok(Json(response));
    }

    let wants = |t: &str| types.is_empty() || types.iter().any(|s| s == t);
    let pattern = like_pattern(q);

    if wants("tasks") {
        response["tasks"] = search_task_group(&mut conn, &scope, &user.id, &pattern, q).await?;
    }
    if wants("projects") {
        response["projects"] = search_project_group(&mut conn, &scope, &pattern).await?;
    }
    if wants("users") {
        response["users"] = search_user_group(&mut conn, &scope, &pattern).await?;
    }
    if wants("comments") {
        response["comments"] = search_comment_group(&mut conn, &scope, &user.id, &pattern).await?;
    }
    if wants("attachments") {
        response["attachments"] =
            search_attachment_group(&mut conn, &scope, &user.id, &pattern).await?;
    }
    if wants("artifacts") {
        response["artifacts"] = if scope.is_guest_only {
            serde_json::json!({ "items": [] })
        } else {
            search_artifact_group(&mut conn, &scope, &pattern, q).await?
        };
    }
    Ok(Json(response))
}

/// The authorized-task WHERE fragment shared by the task/comment/attachment
/// searches. Full-visibility projects pass as-is; own-only projects are
/// constrained to the caller's assignments. Returns an empty string when
/// the caller has no reachable surface (empty results, not an error).
fn task_scope_clause(scope: &SearchScope, user_id: &str, values: &mut Vec<FVal>) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !scope.projects.is_empty() {
        let ph = bind_id_list_fvals(values, &scope.projects);
        parts.push(format!("t.project_id IN ({ph})"));
    }
    if !scope.own_only_projects.is_empty() {
        let ph = bind_id_list_fvals(values, &scope.own_only_projects);
        values.push(FVal::S(user_id.to_string()));
        parts.push(format!("(t.project_id IN ({ph}) AND t.assignee_id = ?)"));
    }
    parts.join(" OR ")
}

/// Text predicate shared by task searches: title / description / label
/// names / assignee display names, plus an exact task-id hit (task
/// identifiers are UUID strings).
fn task_text_predicate(values: &mut Vec<FVal>, pattern: &str, q: &str) {
    for _ in 0..4 {
        values.push(FVal::S(pattern.to_string()));
    }
    values.push(FVal::S(q.to_string()));
}

fn task_text_sql() -> &'static str {
    "(LOWER(t.title) LIKE ? ESCAPE '|' \
      OR LOWER(COALESCE(t.description, '')) LIKE ? ESCAPE '|' \
      OR EXISTS (SELECT 1 FROM task_labels tl JOIN labels l ON l.id = tl.label_id \
         WHERE tl.task_id = t.id AND LOWER(l.name) LIKE ? ESCAPE '|') \
      OR EXISTS (SELECT 1 FROM users ua WHERE ua.id = t.assignee_id \
         AND LOWER(ua.display_name) LIKE ? ESCAPE '|') \
      OR t.id = ?)"
}

async fn search_task_group(
    conn: &mut Conn<'_>,
    scope: &SearchScope,
    user_id: &str,
    pattern: &str,
    q: &str,
) -> Result<Value, AppError> {
    let mut values: Vec<FVal> = Vec::new();
    let scope_clause = task_scope_clause(scope, user_id, &mut values);
    if scope_clause.is_empty() {
        return Ok(serde_json::json!({ "items": [], "total": 0 }));
    }
    task_text_predicate(&mut values, pattern, q);
    // Authorization first, then the text predicate — grouped so the OR for
    // the id hit can never widen the scope.
    let where_clause = format!("({scope_clause}) AND ({})", task_text_sql());

    let count_sql = format!("SELECT COUNT(*) AS n FROM tasks t WHERE {where_clause}");
    let mut count_args = Args::new();
    bind_fvals(&mut count_args, &values);
    let total = conn
        .fetch_optional(&count_sql, count_args)
        .await?
        .map_or(0, |r| r.try_get::<i64, _>("n").unwrap_or(0));

    let mut page_args = Args::new();
    bind_fvals(&mut page_args, &values);
    page_args.i(QUICK_RESULTS_PER_GROUP);
    let rows = conn
        .fetch_all(
            &format!(
                "SELECT t.id, t.title, t.status, t.priority, t.project_id, \
                        p.name AS project_name, t.team_id \
                 FROM tasks t JOIN projects p ON p.id = t.project_id \
                 WHERE {where_clause} \
                 ORDER BY t.updated_at DESC, t.id ASC LIMIT ?"
            ),
            page_args,
        )
        .await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            Ok(serde_json::json!({
                "id": r.try_get::<String, _>("id")?,
                "title": r.try_get::<String, _>("title")?,
                "status": r.try_get::<String, _>("status")?,
                "priority": r.try_get::<String, _>("priority")?,
                "project_id": r.try_get::<String, _>("project_id")?,
                "project_name": r.try_get::<String, _>("project_name")?,
                "team_id": r.try_get::<String, _>("team_id")?,
            }))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(serde_json::json!({ "items": items, "total": total }))
}

async fn search_project_group(
    conn: &mut Conn<'_>,
    scope: &SearchScope,
    pattern: &str,
) -> Result<Value, AppError> {
    // Guests: granted projects always; teams with `view_project_list`
    // contribute their projects too. Members: scope.projects already covers
    // every team project.
    let mut project_ids = scope.projects.clone();
    for team in &scope.project_list_teams {
        let mut a = Args::new();
        a.s(team);
        let rows = conn
            .fetch_all(
                "SELECT id FROM projects WHERE team_id = ? \
                 AND deleted_at IS NULL",
                a,
            )
            .await?;
        for r in rows {
            if let Ok(id) = r.try_get::<String, _>("id")
                && !project_ids.contains(&id)
            {
                project_ids.push(id);
            }
        }
    }
    if project_ids.is_empty() {
        return Ok(serde_json::json!({ "items": [] }));
    }
    let mut values: Vec<FVal> = Vec::new();
    let ph = bind_id_list_fvals(&mut values, &project_ids);
    values.push(FVal::S(pattern.to_string()));
    values.push(FVal::S(pattern.to_string()));
    let sql = format!(
        "SELECT id, team_id, name, status FROM projects \
         WHERE id IN ({ph}) \
         AND (LOWER(name) LIKE ? ESCAPE '|' \
         OR LOWER(COALESCE(description, '')) LIKE ? ESCAPE '|') \
         ORDER BY name ASC LIMIT {QUICK_RESULTS_PER_GROUP}"
    );
    let mut args = Args::new();
    bind_fvals(&mut args, &values);
    let rows = conn.fetch_all(&sql, args).await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            Ok(serde_json::json!({
                "id": r.try_get::<String, _>("id")?,
                "team_id": r.try_get::<String, _>("team_id")?,
                "name": r.try_get::<String, _>("name")?,
                "status": r.try_get::<String, _>("status")?,
            }))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(serde_json::json!({ "items": items }))
}

async fn search_user_group(
    conn: &mut Conn<'_>,
    scope: &SearchScope,
    pattern: &str,
) -> Result<Value, AppError> {
    if scope.member_teams.is_empty() {
        return Ok(serde_json::json!({ "items": [] }));
    }
    let mut values: Vec<FVal> = Vec::new();
    let ph = bind_id_list_fvals(&mut values, &scope.member_teams);
    for _ in 0..3 {
        values.push(FVal::S(pattern.to_string()));
    }
    let sql = format!(
        "SELECT DISTINCT u.id, u.display_name, u.username FROM users u \
         JOIN team_members tm ON tm.user_id = u.id \
         WHERE tm.team_id IN ({ph}) \
         AND (LOWER(u.display_name) LIKE ? ESCAPE '|' \
         OR LOWER(u.username) LIKE ? ESCAPE '|' \
         OR LOWER(u.email) LIKE ? ESCAPE '|') \
         ORDER BY u.display_name ASC LIMIT {QUICK_RESULTS_PER_GROUP}"
    );
    let mut args = Args::new();
    bind_fvals(&mut args, &values);
    let rows = conn.fetch_all(&sql, args).await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            Ok(serde_json::json!({
                "id": r.try_get::<String, _>("id")?,
                "display_name": r.try_get::<String, _>("display_name")?,
                "username": r.try_get::<Option<String>, _>("username")?,
            }))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(serde_json::json!({ "items": items }))
}

async fn search_comment_group(
    conn: &mut Conn<'_>,
    scope: &SearchScope,
    user_id: &str,
    pattern: &str,
) -> Result<Value, AppError> {
    let mut values: Vec<FVal> = Vec::new();
    let scope_clause = task_scope_clause(scope, user_id, &mut values);
    if scope_clause.is_empty() {
        return Ok(serde_json::json!({ "items": [] }));
    }
    values.push(FVal::S(pattern.to_string()));
    // Guests only ever see guest-visible comments (established portable
    // boolean predicate — comments.rs uses the same form).
    let guest_clause = if scope.is_guest_only {
        " AND c.guest_visible = TRUE"
    } else {
        ""
    };
    let sql = format!(
        "SELECT c.id, c.task_id, c.body, c.author_id, c.created_at, t.title AS task_title \
         FROM comments c JOIN tasks t ON t.id = c.task_id \
         WHERE ({scope_clause}) AND LOWER(c.body) LIKE ? ESCAPE '|'{guest_clause} \
         ORDER BY c.created_at DESC LIMIT {QUICK_RESULTS_PER_GROUP}"
    );
    let mut args = Args::new();
    bind_fvals(&mut args, &values);
    let rows = conn.fetch_all(&sql, args).await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            let body: String = r.try_get("body")?;
            Ok(serde_json::json!({
                "id": r.try_get::<String, _>("id")?,
                "task_id": r.try_get::<String, _>("task_id")?,
                "task_title": r.try_get::<String, _>("task_title")?,
                "author_id": r.try_get::<String, _>("author_id")?,
                "created_at": r.try_get::<i64, _>("created_at")?,
                "snippet": util::truncate(body.trim(), 160),
            }))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(serde_json::json!({ "items": items }))
}

async fn search_attachment_group(
    conn: &mut Conn<'_>,
    scope: &SearchScope,
    user_id: &str,
    pattern: &str,
) -> Result<Value, AppError> {
    let mut values: Vec<FVal> = Vec::new();
    let scope_clause = task_scope_clause(scope, user_id, &mut values);
    if scope_clause.is_empty() {
        return Ok(serde_json::json!({ "items": [] }));
    }
    values.push(FVal::S(pattern.to_string()));
    let sql = format!(
        "SELECT a.id, a.task_id, a.filename, a.mime_type, a.size_bytes, t.title AS task_title \
         FROM task_attachments a JOIN tasks t ON t.id = a.task_id \
         WHERE ({scope_clause}) AND a.deleted_at IS NULL \
         AND LOWER(a.filename) LIKE ? ESCAPE '|' \
         ORDER BY a.filename ASC LIMIT {QUICK_RESULTS_PER_GROUP}"
    );
    let mut args = Args::new();
    bind_fvals(&mut args, &values);
    let rows = conn.fetch_all(&sql, args).await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            Ok(serde_json::json!({
                "id": r.try_get::<String, _>("id")?,
                "task_id": r.try_get::<String, _>("task_id")?,
                "task_title": r.try_get::<String, _>("task_title")?,
                "filename": r.try_get::<String, _>("filename")?,
                "mime_type": r.try_get::<Option<String>, _>("mime_type")?,
                "size_bytes": r.try_get::<Option<i64>, _>("size_bytes")?,
            }))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    Ok(serde_json::json!({ "items": items }))
}

/// Development artifacts (member-only). Pull requests by title/number and,
/// when the cap allows, workflow runs by workflow name / head SHA — both
/// scoped to repositories mapped onto authorized projects.
async fn search_artifact_group(
    conn: &mut Conn<'_>,
    scope: &SearchScope,
    pattern: &str,
    q: &str,
) -> Result<Value, AppError> {
    if scope.projects.is_empty() {
        return Ok(serde_json::json!({ "items": [] }));
    }
    let mut values: Vec<FVal> = Vec::new();
    let ph = bind_id_list_fvals(&mut values, &scope.projects);
    values.push(FVal::S(pattern.to_string()));
    // Numeric queries match the PR number exactly (portable i64 bind —
    // `CAST(… AS CHAR)` means char(1) on PostgreSQL).
    let q_number = q.parse::<i64>().ok();
    if let Some(number) = q_number {
        values.push(FVal::I(number));
    }
    let number_clause = if q_number.is_some() {
        " OR pr.number = ?"
    } else {
        ""
    };
    let sql = format!(
        "SELECT COALESCE(pr.title, CONCAT('#', pr.number)) AS title, \
                pr.state AS state, pr.html_url AS url, ir.full_name AS repo_name, \
                pr.number \
         FROM integration_pull_requests pr \
         JOIN integration_repositories ir ON ir.id = pr.repository_row_id \
         JOIN integration_repository_projects irp ON irp.repository_id = ir.id \
         WHERE irp.project_id IN ({ph}) \
         AND (LOWER(COALESCE(pr.title, '')) LIKE ? ESCAPE '|'{number_clause}) \
         ORDER BY pr.number DESC LIMIT {QUICK_RESULTS_PER_GROUP}"
    );
    let mut args = Args::new();
    bind_fvals(&mut args, &values);
    let rows = conn.fetch_all(&sql, args).await?;
    let mut items: Vec<Value> = rows
        .iter()
        .map(|r| {
            Ok(serde_json::json!({
                "type": "pull_request",
                "title": r.try_get::<Option<String>, _>("title")?,
                "state": r.try_get::<Option<String>, _>("state")?,
                "url": r.try_get::<Option<String>, _>("url")?,
                "repo": r.try_get::<Option<String>, _>("repo_name")?,
            }))
        })
        .collect::<Result<Vec<_>, AppError>>()?;

    if i64::try_from(items.len()).unwrap_or(i64::MAX) < QUICK_RESULTS_PER_GROUP {
        let mut values: Vec<FVal> = Vec::new();
        let ph = bind_id_list_fvals(&mut values, &scope.projects);
        values.push(FVal::S(pattern.to_string()));
        values.push(FVal::S(pattern.to_string()));
        let sql = format!(
            "SELECT COALESCE(wr.workflow_name, wr.head_sha) AS title, \
                    wr.status AS state, ir.full_name AS repo_name \
             FROM integration_workflow_runs wr \
             JOIN integration_repositories ir ON ir.id = wr.repository_row_id \
             JOIN integration_repository_projects irp ON irp.repository_id = ir.id \
             WHERE irp.project_id IN ({ph}) \
             AND (LOWER(COALESCE(wr.workflow_name, '')) LIKE ? ESCAPE '|' \
                  OR LOWER(COALESCE(wr.head_sha, '')) LIKE ? ESCAPE '|') \
             LIMIT {QUICK_RESULTS_PER_GROUP}"
        );
        let mut args = Args::new();
        bind_fvals(&mut args, &values);
        let rows = conn.fetch_all(&sql, args).await?;
        for r in rows {
            items.push(serde_json::json!({
                "type": "workflow_run",
                "title": r.try_get::<Option<String>, _>("title")?,
                "state": r.try_get::<Option<String>, _>("state")?,
                "url": Value::Null,
                "repo": r.try_get::<Option<String>, _>("repo_name")?,
            }));
        }
    }
    Ok(serde_json::json!({ "items": items }))
}

// ---------------------------------------------------------------------------
// Paginated cross-team task search
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct SearchTasksQuery {
    #[serde(default)]
    pub q: Option<String>,
    pub team_id: Option<String>,
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub page_size: Option<u32>,
}

/// Paginated task search across every authorized project (optionally within
/// one member team).
async fn search_tasks(
    State(state): State<AppState>,
    user: AuthedUser,
    Query(query): Query<SearchTasksQuery>,
) -> Result<Json<Value>, AppError> {
    let q = query.q.as_deref().map_or("", str::trim);
    if q.chars().count() > MAX_TEXT_TERM {
        return Err(field_err("q", "q must be at most 200 characters"));
    }
    let (page, page_size, offset) = tasks::pagination(query.page, query.page_size);

    let mut conn = state.db.conn();
    let mut scope = resolve_scope(&mut conn, &user.id).await?;
    if let Some(team_id) = query.team_id.as_deref().filter(|s| !s.is_empty()) {
        teams::require_membership(&mut conn, team_id, &user.id).await?;
        let mut a = Args::new();
        a.s(team_id);
        let rows = conn
            .fetch_all(
                "SELECT id FROM projects WHERE team_id = ? \
                 AND deleted_at IS NULL",
                a,
            )
            .await?;
        let team_projects: Vec<String> = rows.iter().filter_map(|r| r.try_get("id").ok()).collect();
        scope.projects.retain(|id| team_projects.contains(id));
        scope
            .own_only_projects
            .retain(|id| team_projects.contains(id));
    }
    if scope.projects.is_empty() && scope.own_only_projects.is_empty() {
        return Ok(Json(serde_json::json!({
            "items": [], "page": page, "page_size": page_size, "total": 0,
        })));
    }

    let mut values: Vec<FVal> = Vec::new();
    let scope_clause = task_scope_clause(&scope, &user.id, &mut values);
    if scope_clause.is_empty() {
        return Ok(Json(serde_json::json!({
            "items": [], "page": page, "page_size": page_size, "total": 0,
        })));
    }
    let mut where_clause = format!("({scope_clause}) AND t.parent_task_id IS NULL");
    if !q.is_empty() {
        let pattern = like_pattern(q);
        for _ in 0..3 {
            values.push(FVal::S(pattern.clone()));
        }
        where_clause.push_str(
            " AND (LOWER(t.title) LIKE ? ESCAPE '|' \
             OR LOWER(COALESCE(t.description, '')) LIKE ? ESCAPE '|' \
             OR EXISTS (SELECT 1 FROM task_labels tl JOIN labels l ON l.id = tl.label_id \
                WHERE tl.task_id = t.id AND LOWER(l.name) LIKE ? ESCAPE '|'))",
        );
    }

    let count_sql = format!("SELECT COUNT(*) AS n FROM tasks t WHERE {where_clause}");
    let mut count_args = Args::new();
    bind_fvals(&mut count_args, &values);
    let total = conn
        .fetch_optional(&count_sql, count_args)
        .await?
        .map_or(0, |r| r.try_get::<i64, _>("n").unwrap_or(0));

    let mut page_args = Args::new();
    bind_fvals(&mut page_args, &values);
    page_args.i(i64::from(page_size)).i(offset);
    let id_rows = conn
        .fetch_all(
            &format!(
                "SELECT t.id FROM tasks t WHERE {where_clause} \
                 ORDER BY t.updated_at DESC, t.id ASC LIMIT ? OFFSET ?"
            ),
            page_args,
        )
        .await?;
    let ids: Vec<String> = id_rows
        .iter()
        .filter_map(|r| r.try_get::<String, _>("id").ok())
        .collect();

    let items = if ids.is_empty() {
        Vec::new()
    } else {
        let placeholders = vec!["?"; ids.len()].join(", ");
        let mut args = Args::new();
        for id in &ids {
            args.s(id.clone());
        }
        let rows = conn
            .fetch_all(
                &format!(
                    "SELECT {} FROM tasks WHERE id IN ({placeholders})",
                    tasks::TASK_COLUMNS
                ),
                args,
            )
            .await?;
        let mut by_id: HashMap<String, tasks::TaskCore> = HashMap::with_capacity(rows.len());
        for row in rows {
            let core = tasks::row_to_task_core(&row)?;
            by_id.insert(core.id.clone(), core);
        }
        let cores: Vec<tasks::TaskCore> = ids.iter().filter_map(|id| by_id.remove(id)).collect();
        tasks::embed_extras(&mut conn, cores).await?
    };

    Ok(Json(serde_json::json!({
        "items": items, "page": page, "page_size": page_size, "total": total,
    })))
}

// ---------------------------------------------------------------------------
// Advanced task query (filter tree over one project)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct QueryTasksBody {
    #[serde(default)]
    pub filter: Option<Value>,
    #[serde(default)]
    pub sort: Option<String>,
    #[serde(default)]
    pub order: Option<String>,
    #[serde(default)]
    pub page: Option<u32>,
    #[serde(default)]
    pub page_size: Option<u32>,
}

/// Structured task listing for a project using the shared filter model.
/// Guests: the same surface gating as the plain list (`view_project_tasks`
/// / `view_task_own`) and date redaction without `view_task_dates`.
async fn query_tasks(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(project_id): Path<String>,
    Json(body): Json<QueryTasksBody>,
) -> Result<Json<tasks::PaginatedTasks>, AppError> {
    let mut conn = state.db.conn();
    let (project, actor) =
        crate::projects::require_project_access(&mut conn, &project_id, &user.id).await?;

    let mut restrict_to_assignee: Option<String> = None;
    let mut dates_redacted = false;
    if actor.is_guest() {
        let full = crate::projects::guest_has_surface(
            &mut conn,
            &project.team_id,
            &project_id,
            &user.id,
            "view_project_tasks",
        )
        .await?;
        let own = !full
            && crate::projects::guest_has_surface(
                &mut conn,
                &project.team_id,
                &project_id,
                &user.id,
                "view_task_own",
            )
            .await?;
        if !full && !own {
            return Err(AppError::NotFound("project not found"));
        }
        if own {
            restrict_to_assignee = Some(user.id.clone());
        }
        dates_redacted = !crate::projects::guest_has_surface(
            &mut conn,
            &project.team_id,
            &project_id,
            &user.id,
            "view_task_dates",
        )
        .await?;
    }

    let sort_sql = tasks::sort_expression(body.sort.as_deref())?;
    let dir_sql = tasks::sort_direction(body.order.as_deref())?;
    let (page, page_size, offset) = tasks::pagination(body.page, body.page_size);

    let mut where_clause = String::from("t.project_id = ? AND t.parent_task_id IS NULL");
    let mut values: Vec<FVal> = vec![FVal::S(project_id.clone())];
    if let Some(assignee) = restrict_to_assignee {
        values.push(FVal::S(assignee));
        where_clause.push_str(" AND t.assignee_id = ?");
    }
    if let Some(filter) = &body.filter {
        let raw: RawFilterNode = serde_json::from_value(filter.clone()).map_err(|_| {
            field_err(
                "filter",
                "filter must be a condition tree (kind group/condition)",
            )
        })?;
        let mut node_count = 0usize;
        let fragment = compile_filter(&raw, 0, &mut node_count, &mut values)?;
        where_clause.push_str(&format!(" AND {fragment}"));
    }

    let count_sql = format!("SELECT COUNT(*) AS n FROM tasks t WHERE {where_clause}");
    let mut count_args = Args::new();
    bind_fvals(&mut count_args, &values);
    let total = conn
        .fetch_optional(&count_sql, count_args)
        .await?
        .map_or(0, |r| r.try_get::<i64, _>("n").unwrap_or(0));

    let mut page_args = Args::new();
    bind_fvals(&mut page_args, &values);
    page_args.i(i64::from(page_size)).i(offset);
    let id_rows = conn
        .fetch_all(
            &format!(
                "SELECT t.id FROM tasks t WHERE {where_clause} \
                 ORDER BY {sort_sql} {dir_sql}, t.id ASC LIMIT ? OFFSET ?"
            ),
            page_args,
        )
        .await?;
    let ids: Vec<String> = id_rows
        .iter()
        .filter_map(|r| r.try_get::<String, _>("id").ok())
        .collect();

    let mut items = if ids.is_empty() {
        Vec::new()
    } else {
        let placeholders = vec!["?"; ids.len()].join(", ");
        let mut args = Args::new();
        for id in &ids {
            args.s(id.clone());
        }
        let rows = conn
            .fetch_all(
                &format!(
                    "SELECT {} FROM tasks WHERE id IN ({placeholders})",
                    tasks::TASK_COLUMNS
                ),
                args,
            )
            .await?;
        let mut by_id: HashMap<String, tasks::TaskCore> = HashMap::with_capacity(rows.len());
        for row in rows {
            let core = tasks::row_to_task_core(&row)?;
            by_id.insert(core.id.clone(), core);
        }
        let cores: Vec<tasks::TaskCore> = ids.iter().filter_map(|id| by_id.remove(id)).collect();
        tasks::embed_extras(&mut conn, cores).await?
    };
    if dates_redacted {
        tasks::redact_task_dates(&mut items);
    }

    Ok(Json(tasks::PaginatedTasks {
        items,
        page,
        page_size,
        total,
    }))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Compile a JSON filter to SQL (test helper).
    fn compile(filter: Value) -> (String, Vec<String>) {
        let raw: RawFilterNode = serde_json::from_value(filter).unwrap();
        let mut values = Vec::new();
        let mut count = 0usize;
        let sql = compile_filter(&raw, 0, &mut count, &mut values).expect("compiles");
        (
            sql,
            values
                .into_iter()
                .map(|v| match v {
                    FVal::S(s) => s,
                    FVal::I(i) => i.to_string(),
                })
                .collect(),
        )
    }

    /// Assert a validation error mentions `field` (the Display of
    /// `AppError::Validation` is just "validation failed").
    fn assert_field_err(err: AppError, needle: &str) {
        match err {
            AppError::Validation(fields) => {
                assert!(
                    fields
                        .iter()
                        .any(|f| f.field.contains(needle) || f.message.contains(needle)),
                    "no field error mentions `{needle}`: {fields:?}"
                );
            }
            other => panic!("expected a validation error, got: {other:?}"),
        }
    }

    fn compile_expect_err(filter: Value) -> AppError {
        let raw: RawFilterNode = serde_json::from_value(filter).unwrap();
        let mut values = Vec::new();
        let mut count = 0usize;
        compile_filter(&raw, 0, &mut count, &mut values).unwrap_err()
    }

    #[test]
    fn single_condition_compiles_with_bound_values() {
        let (sql, vals) = compile(json!({
            "kind": "condition", "field": "status", "operator": "in",
            "value": ["todo", "in_progress"]
        }));
        assert_eq!(sql, "t.status IN (?, ?)");
        assert_eq!(vals.len(), 2);
    }

    #[test]
    fn and_group_nests_with_parens() {
        let (sql, vals) = compile(json!({
            "kind": "group", "op": "and", "children": [
                {"kind": "condition", "field": "priority", "operator": "in", "value": ["high"]},
                {"kind": "condition", "field": "assignee_id", "operator": "is", "value": "u1"}
            ]
        }));
        assert!(sql.starts_with('(') && sql.ends_with(')'));
        assert!(sql.contains("t.priority IN (?)"));
        assert!(sql.contains("t.assignee_id = ?"));
        assert_eq!(vals.len(), 2);
    }

    #[test]
    fn or_group_joins_with_or() {
        let (sql, _) = compile(json!({
            "kind": "group", "op": "or", "children": [
                {"kind": "condition", "field": "status", "operator": "in", "value": ["todo"]},
                {"kind": "condition", "field": "status", "operator": "in", "value": ["closed"]}
            ]
        }));
        assert!(sql.contains(" OR "), "{sql}");
    }

    #[test]
    fn unknown_field_is_rejected() {
        let err = compile_expect_err(json!({
            "kind": "condition", "field": "password_hash", "operator": "contains",
            "value": "x"
        }));
        assert_field_err(err, "unsupported combination");
    }

    #[test]
    fn unknown_status_value_is_rejected() {
        let err = compile_expect_err(json!({
            "kind": "condition", "field": "status", "operator": "in",
            "value": ["archived"]
        }));
        assert_field_err(err, "status");
    }

    #[test]
    fn text_values_are_escaped_for_like() {
        let (_, vals) = compile(json!({
            "kind": "condition", "field": "title", "operator": "contains",
            "value": "100%_done|"
        }));
        // '|' doubles; '%' and '_' are escaped with a leading '|':
        // input `100%_done|` -> `100|%|_done||`.
        assert_eq!(vals[0], "%100|%|_done||%");
    }

    #[test]
    fn overdue_true_condition_binds_today_and_open_statuses() {
        let (sql, vals) = compile(json!({
            "kind": "condition", "field": "overdue", "operator": "is", "value": true
        }));
        assert!(sql.contains("t.due_date < ?"));
        assert!(sql.contains("NOT IN ('closed', 'resolved')"));
        assert_eq!(vals.len(), 1);
    }

    #[test]
    fn between_dates_bind_two_values() {
        let (sql, vals) = compile(json!({
            "kind": "condition", "field": "due_date", "operator": "between",
            "value": ["2026-01-01", "2026-01-31"]
        }));
        assert!(sql.contains(">= ?") && sql.contains("<= ?"));
        assert_eq!(vals.len(), 2);
    }

    #[test]
    fn invalid_date_is_rejected() {
        let err = compile_expect_err(json!({
            "kind": "condition", "field": "due_date", "operator": "on_or_after",
            "value": "2026-13-40"
        }));
        assert_field_err(err, "invalid date");
    }

    #[test]
    fn created_at_converts_iso_day_to_epoch_ms() {
        let (sql, vals) = compile(json!({
            "kind": "condition", "field": "created_at", "operator": "on_or_after",
            "value": "2026-01-01"
        }));
        assert_eq!(sql, "t.created_at >= ?");
        // 2026-01-01 UTC midnight.
        assert_eq!(vals[0], "1767225600000");
    }

    #[test]
    fn depth_limit_rejects_deep_nesting() {
        let mut node = json!({
            "kind": "condition", "field": "status", "operator": "in", "value": ["todo"]
        });
        for _ in 0..10 {
            node = json!({"kind": "group", "op": "and", "children": [node]});
        }
        let err = compile_expect_err(node);
        match err {
            AppError::Validation(fields) => assert!(
                fields.iter().any(|f| {
                    f.message.contains("nested too deeply")
                        || f.message.contains("too many conditions")
                }),
                "{fields:?}"
            ),
            other => panic!("expected a validation error, got: {other:?}"),
        }
    }

    #[test]
    fn node_limit_rejects_wide_trees() {
        let leaf =
            json!({"kind": "condition", "field": "status", "operator": "in", "value": ["todo"]});
        let children: Vec<Value> = (0..60).map(|_| leaf.clone()).collect();
        let err = compile_expect_err(json!({"kind": "group", "op": "and", "children": children}));
        assert_field_err(err, "too many conditions");
    }

    #[test]
    fn label_has_none_negates_exists() {
        let (sql, _) = compile(json!({
            "kind": "condition", "field": "label_id", "operator": "has_none",
            "value": ["l1", "l2"]
        }));
        assert!(sql.starts_with("NOT EXISTS"));
        assert!(sql.contains("tl.task_id = t.id"));
    }

    #[test]
    fn label_has_any_builds_exists() {
        let (sql, vals) = compile(json!({
            "kind": "condition", "field": "label_id", "operator": "has_any",
            "value": ["l1"]
        }));
        assert!(sql.starts_with("EXISTS"));
        assert_eq!(vals.len(), 1);
    }

    #[test]
    fn not_is_user_includes_unassigned() {
        let (sql, _) = compile(json!({
            "kind": "condition", "field": "assignee_id", "operator": "is_not",
            "value": "u1"
        }));
        assert!(sql.contains("t.assignee_id IS NULL OR t.assignee_id <> ?"));
    }

    #[test]
    fn validate_filter_tree_rejects_garbage() {
        assert!(validate_filter_tree(&json!("not a tree")).is_err());
        assert!(
            validate_filter_tree(&json!({
                "kind": "condition", "field": "evil", "operator": "eq", "value": 1
            }))
            .is_err()
        );
        assert!(
            validate_filter_tree(&json!({
                "kind": "condition", "field": "status", "operator": "in", "value": ["todo"]
            }))
            .is_ok()
        );
    }
}
