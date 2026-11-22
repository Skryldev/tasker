//! Dry Run / Test Run engine (Increment 19): safe, side-effect-free rule
//! validation and execution simulation.
//!
//! Isolation architecture: the dry run reuses the authoritative pieces —
//! the strict DSL parser/validator (`conditions`), the action model
//! (`actions`), the taskless compatibility gates, and the *exact* evaluator
//! (`Condition::evaluate_traced`, which `evaluate` delegates to). It never
//! touches the mutation paths: no task writes, no notification records, no
//! outbox intents, no execution rows, no rule lifecycle changes, and no
//! HTTP I/O. Handlers only SELECT rule rows; every other artifact is
//! computed in memory and returned.
//!
//! Two modes:
//! - `validate` — validate the trigger/condition/actions (draft or stored)
//!   and report structured errors without a sample.
//! - `simulate` — additionally build a typed evaluation context from a
//!   validated sample, evaluate the real condition tree with a per-node
//!   trace, and report the planned (never executed) action sequence.

use axum::extract::{Path, State};
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

use crate::auth::AuthedUser;
use sqlx::Row;
use crate::error::{AppError, FieldError};
use crate::state::AppState;

use super::actions::ActionDef;
use super::conditions::{EvalContext, EvalTrace, Field};
use super::events::{EventOrigin, TriggerType};
use super::api::{require_manage_rules, rule_field_error};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/teams/{team_id}/rules/dry-run", post(dry_run_draft))
        .route("/rules/{rule_id}/dry-run", post(dry_run_saved))
}

// ---------------------------------------------------------------------------
// Sample model (typed structured input, validated against the registry)
// ---------------------------------------------------------------------------

/// Field kinds mirrored from the registry (conditions::Field). Values are
/// bounded text or null; enum kinds validate against the canonical
/// vocabularies, uuids parse-check, text is length-capped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SampleKind {
    Status,
    Priority,
    Uuid,
    Text,
}

fn sample_kind(field: Field) -> SampleKind {
    match field {
        Field::TaskStatus
        | Field::EventPreviousStatus
        | Field::EventNewStatus => SampleKind::Status,
        Field::TaskPriority
        | Field::EventPreviousPriority
        | Field::EventNewPriority => SampleKind::Priority,
        Field::TaskAssigneeId
        | Field::TaskReporterId
        | Field::EventActorId => SampleKind::Uuid,
        Field::IntegrationProvider
        | Field::IntegrationEventType
        | Field::IntegrationBranch
        | Field::IntegrationRepository
        | Field::IntegrationActor
        | Field::IntegrationCommitCount
        | Field::ScheduleScheduleId
        | Field::ScheduleOccurrenceAt
        | Field::ScheduleFiring => SampleKind::Text,
    }
}

const SAMPLE_TEXT_MAX_CHARS: usize = 255;

fn validate_sample_value(field: Field, raw: &Value) -> Result<Option<String>, String> {
    match raw {
        Value::Null => {
            // Non-nullable registry fields reject null samples: they can
            // never hold null in the database.
            match sample_kind(field) {
                SampleKind::Status | SampleKind::Priority => Err(format!(
                    "`{}` is non-nullable and cannot be null in a sample",
                    field.as_str()
                )),
                _ => Ok(None),
            }
        }
        Value::String(s) => {
            if s.chars().count() > SAMPLE_TEXT_MAX_CHARS {
                return Err(format!(
                    "`{}` sample value exceeds {} characters",
                    field.as_str(),
                    SAMPLE_TEXT_MAX_CHARS
                ));
            }
            match sample_kind(field) {
                SampleKind::Status => {
                    if crate::tasks::STATUSES.contains(&s.as_str()) {
                        Ok(Some(s.clone()))
                    } else {
                        Err(format!(
                            "unknown status `{s}`; expected one of {:?}",
                            crate::tasks::STATUSES
                        ))
                    }
                }
                SampleKind::Priority => {
                    if crate::tasks::PRIORITIES.contains(&s.as_str()) {
                        Ok(Some(s.clone()))
                    } else {
                        Err(format!(
                            "unknown priority `{s}`; expected one of {:?}",
                            crate::tasks::PRIORITIES
                        ))
                    }
                }
                SampleKind::Uuid => {
                    if uuid::Uuid::parse_str(s).is_ok() {
                        Ok(Some(s.to_lowercase()))
                    } else {
                        Err(format!("`{}` sample value must be a UUID", field.as_str()))
                    }
                }
                SampleKind::Text => Ok(Some(s.clone())),
            }
        }
        _ => Err(format!(
            "`{}` sample value must be a string or null",
            field.as_str()
        )),
    }
}

/// Parse and validate `{"fields": {"<registry field>": "value"|null}}`.
/// Unknown keys are rejected (the registry is closed); values are typed.
fn parse_sample(
    raw: &Value,
    namespace: super::events::TriggerNamespace,
) -> Result<(BTreeMap<String, Option<String>>, Vec<String>), AppError> {
    let obj = raw.as_object().ok_or_else(|| {
        rule_field_error("sample", "`sample` must be an object with a `fields` map".into())
    })?;
    let fields = obj.get("fields").ok_or_else(|| {
        rule_field_error("sample", "`sample.fields` is required".into())
    })?;
    let map = fields.as_object().ok_or_else(|| {
        rule_field_error("sample.fields", "`sample.fields` must be an object".into())
    })?;

    let valid: Vec<&'static str> = Field::all_for_namespace(namespace)
        .iter()
        .map(|f| f.as_str())
        .collect();
    let mut out: BTreeMap<String, Option<String>> = BTreeMap::new();
    let mut errors: Vec<FieldError> = Vec::new();
    for (key, value) in map {
        let parsed = Field::parse(key).ok_or_else(|| {
            rule_field_error(
                "sample.fields",
                format!("unknown condition field `{key}`; the closed registry for this trigger namespace is: {}", valid.join(", ")),
            )
        })?;
        if parsed.namespace() != namespace {
            return Err(rule_field_error(
                "sample.fields",
                format!("field `{key}` does not belong to this trigger's namespace"),
            ));
        }
        match validate_sample_value(parsed, value) {
            Ok(v) => {
                out.insert(key.clone(), v);
            }
            Err(message) => errors.push(FieldError::new("sample.fields", message)),
        }
    }
    if !errors.is_empty() {
        return Err(AppError::Validation(errors));
    }
    // Defaults warning for task-namespace fields the evaluator always
    // resolves: absent task.status/task.priority fall back to canonical
    // values (explicitly reported, never silent).
    let mut warnings = Vec::new();
    if namespace == super::events::TriggerNamespace::Task {
        for (key, default) in [
            ("task.status", "todo"),
            ("task.priority", "medium"),
        ] {
            if !out.contains_key(key) {
                warnings.push(format!(
                    "sample omits `{key}`; defaulted to `{default}` for evaluation"
                ));
                out.insert(key.to_string(), Some(default.to_string()));
            }
        }
    }
    Ok((out, warnings))
}

/// Build the evaluation context from a validated sample (owned strings are
/// kept alive by the returned guard struct).
struct SimulationContext {
    task_status: String,
    task_priority: String,
    task_assignee_id: Option<String>,
    task_reporter_id: Option<String>,
    event_actor_id: Option<String>,
    event_previous_status: Option<String>,
    event_new_status: Option<String>,
    event_previous_priority: Option<String>,
    event_new_priority: Option<String>,
    integration: Option<super::conditions::IntegrationEvalOwned>,
    schedule: Option<super::conditions::ScheduleEvalOwned>,
}

impl SimulationContext {
    fn build(
        sample: &BTreeMap<String, Option<String>>,
        namespace: super::events::TriggerNamespace,
    ) -> Self {
        let get = |key: &str| sample.get(key).cloned().flatten();
        Self {
            task_status: get("task.status").unwrap_or_else(|| "todo".to_string()),
            task_priority: get("task.priority").unwrap_or_else(|| "medium".to_string()),
            task_assignee_id: get("task.assignee_id"),
            task_reporter_id: get("task.reporter_id"),
            event_actor_id: get("event.actor_id"),
            event_previous_status: get("event.previous_status"),
            event_new_status: get("event.new_status"),
            event_previous_priority: get("event.previous_priority"),
            event_new_priority: get("event.new_priority"),
            integration: if namespace == super::events::TriggerNamespace::Integration {
                Some(super::conditions::IntegrationEvalOwned {
                    provider: get("integration.provider").unwrap_or_default(),
                    event_type: get("integration.event_type").unwrap_or_default(),
                    branch: get("integration.branch"),
                    repository: get("integration.repository"),
                    actor: get("integration.actor"),
                    commit_count: get("integration.commit_count"),
                })
            } else {
                None
            },
            schedule: if namespace == super::events::TriggerNamespace::Schedule {
                Some(super::conditions::ScheduleEvalOwned {
                    schedule_id: get("schedule.schedule_id").unwrap_or_default(),
                    occurrence_at: get("schedule.occurrence_at").unwrap_or_default(),
                })
            } else {
                None
            },
        }
    }

    fn borrow(&self) -> EvalContext<'_> {
        EvalContext {
            task_status: &self.task_status,
            task_priority: &self.task_priority,
            task_assignee_id: self.task_assignee_id.as_deref(),
            task_reporter_id: self.task_reporter_id.as_deref(),
            event_actor_id: self.event_actor_id.as_deref(),
            event_previous_status: self.event_previous_status.as_deref(),
            event_new_status: self.event_new_status.as_deref(),
            event_previous_priority: self.event_previous_priority.as_deref(),
            event_new_priority: self.event_new_priority.as_deref(),
            // The trigger/origin labels never affect field resolution; the
            // sample context is the evaluation surface.
            event_trigger: TriggerType::TaskStatusChanged,
            event_origin: if self.integration.is_some() {
                EventOrigin::Integration
            } else {
                EventOrigin::User
            },
            event_causing_execution_id: None,
            integration: self.integration.as_ref().map(|i| i.borrow()),
            schedule: self.schedule.as_ref().map(|s| s.borrow()),
        }
    }
}

fn trace_to_json(trace: &EvalTrace) -> Value {
    serde_json::to_value(trace).unwrap_or(Value::Null)
}

// ---------------------------------------------------------------------------
// Request / response shaping
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DryRunSample {
    pub fields: Map<String, Value>,
}

#[derive(Deserialize)]
pub struct DryRunDraftRequest {
    pub trigger_type: String,
    pub condition: Value,
    pub actions: Value,
    /// `validate` (default) or `simulate`.
    #[serde(default)]
    pub mode: Option<String>,
    /// Required for `simulate`.
    #[serde(default)]
    pub sample: Option<Value>,
}

#[derive(Deserialize)]
pub struct DryRunSavedRequest {
    /// Immutable version to simulate; defaults to the current version.
    #[serde(default)]
    pub version: Option<i64>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub sample: Option<Value>,
}

fn field_errors_value(errors: &[FieldError]) -> Value {
    Value::Array(
        errors
            .iter()
            .map(|e| serde_json::json!({ "field": e.field, "message": e.message }))
            .collect(),
    )
}

/// Validate a definition (draft or stored) against its trigger namespace and
/// produce the planned action sequence. Never executes anything.
fn validate_definition(
    trigger_str: &str,
    condition_json: &str,
    actions_json: &str,
) -> Result<(Vec<FieldError>, Vec<(usize, &'static str)>), AppError> {
    let namespace = super::events::trigger_namespace(trigger_str).ok_or_else(|| {
        rule_field_error("trigger_type", format!("unknown trigger `{trigger_str}`"))
    })?;
    let parse_result = match namespace {
        super::events::TriggerNamespace::Task => {
            let trigger =
                TriggerType::parse(trigger_str).expect("task namespace implies a task trigger");
            super::RuleDefinition::from_json(trigger, condition_json, actions_json)
                .map(|def| (def.condition, def.actions))
        }
        // The integration and (later) schedule namespaces share the same
        // taskless action-compatibility gate.
        super::events::TriggerNamespace::Integration => super::validate_integration_definition(
            condition_json,
            actions_json,
        )
        .map(|(condition, actions)| (condition, actions)),
        super::events::TriggerNamespace::Schedule => super::validate_schedule_definition(
            condition_json,
            actions_json,
        )
        .map(|(condition, actions)| (condition, actions)),
    };
    match parse_result {
        Ok((condition, actions)) => {
            let planned = actions
                .iter()
                .enumerate()
                .map(|(i, action)| (i, action_type_name(action)))
                .collect();
            // Force full-tree validation of the parsed tree (already done)
            // and keep the condition alive for simulate mode.
            let _ = &condition;
            Ok((Vec::new(), planned))
        }
        Err(super::RuleError(errors)) => Ok((errors, Vec::new())),
    }
}

fn action_type_name(action: &ActionDef) -> &'static str {
    match action {
        ActionDef::AddComment { .. } => "add_comment",
        ActionDef::SendNotification { .. } => "send_notification",
        ActionDef::SendMessage { .. } => "send_message",
    }
}

/// Shared pipeline for both endpoints. `definition` is the (trigger,
/// condition JSON, actions JSON) triple — from the request (draft) or the
/// stored immutable version.
fn run_dry_run(
    trigger_str: &str,
    condition_json: &str,
    actions_json: &str,
    mode: &str,
    sample_raw: Option<&Value>,
    rule_version: Option<i64>,
) -> Result<Value, AppError> {
    if mode != "validate" && mode != "simulate" {
        return Err(rule_field_error(
            "mode",
            format!("unknown mode `{mode}`; expected validate or simulate"),
        ));
    }

    let (errors, planned) = validate_definition(trigger_str, condition_json, actions_json)?;
    let simulated_at = crate::util::now_ms();
    let mut warnings: Vec<String> = Vec::new();

    if !errors.is_empty() {
        // Invalid definition: report structurally, do not evaluate.
        return Ok(serde_json::json!({
            "mode": mode,
            "trigger_type": trigger_str,
            "rule_version": rule_version,
            "valid": false,
            "errors": field_errors_value(&errors),
            "matched": Value::Null,
            "trace": Value::Null,
            "planned_actions": [],
            "warnings": warnings,
            "executed": false,
            "simulated_at": simulated_at,
        }));
    }

    if mode == "validate" {
        return Ok(serde_json::json!({
            "mode": mode,
            "trigger_type": trigger_str,
            "rule_version": rule_version,
            "valid": true,
            "errors": [],
            "matched": Value::Null,
            "trace": Value::Null,
            "planned_actions": planned
                .into_iter()
                .map(|(i, kind)| serde_json::json!({
                    "index": i, "action_type": kind, "valid": true, "detail": Value::Null,
                }))
                .collect::<Vec<_>>(),
            "warnings": warnings,
            "executed": false,
            "simulated_at": simulated_at,
        }));
    }

    let sample_raw = sample_raw.ok_or_else(|| {
        rule_field_error("sample", "`sample` is required for simulate mode".into())
    })?;
    let namespace = super::events::trigger_namespace(trigger_str)
        .expect("validated definition implies a known namespace");
    let (sample, sample_warnings) = parse_sample(sample_raw, namespace)?;
    warnings.extend(sample_warnings);

    // Condition-referenced fields absent from the sample are reported, not
    // silently treated.
    let condition = match namespace {
        super::events::TriggerNamespace::Task => {
            let trigger =
                TriggerType::parse(trigger_str).expect("task namespace implies a task trigger");
            super::RuleDefinition::from_json(trigger, condition_json, actions_json)
                .expect("validated definition re-parses")
                .condition
        }
        super::events::TriggerNamespace::Integration => super::validate_integration_definition(
            condition_json,
            actions_json,
        )
        .expect("validated definition re-parses")
        .0,
        super::events::TriggerNamespace::Schedule => super::validate_schedule_definition(
            condition_json,
            actions_json,
        )
        .expect("validated definition re-parses")
        .0,
    };
    for field in condition.referenced_fields() {
        if !sample.contains_key(field) {
            warnings.push(format!(
                "condition references `{field}`; the sample does not provide it (treated as missing)"
            ));
        }
    }

    let simulation = SimulationContext::build(&sample, namespace);
    let ctx = simulation.borrow();
    let (matched, trace) = condition.evaluate_traced(&ctx);

    Ok(serde_json::json!({
        "mode": mode,
        "trigger_type": trigger_str,
        "rule_version": rule_version,
        "valid": true,
        "errors": [],
        "matched": matched,
        "trace": trace_to_json(&trace),
        "planned_actions": planned
            .into_iter()
            .map(|(i, kind)| serde_json::json!({
                "index": i, "action_type": kind, "valid": true, "detail": Value::Null,
            }))
            .collect::<Vec<_>>(),
        "warnings": warnings,
        // Explicit, unambiguous isolation statement.
        "executed": false,
        "simulated_at": simulated_at,
    }))
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async fn dry_run_draft(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(team_id): Path<String>,
    Json(body): Json<DryRunDraftRequest>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    let membership = crate::authorization::get_membership(&mut conn, &team_id, &user.id).await?;
    require_manage_rules(membership.map(|m| m.role))?;

    let mode = body.mode.as_deref().unwrap_or("validate").to_string();
    let condition_json =
        serde_json::to_string(&body.condition).map_err(|e| AppError::internal(e.to_string()))?;
    let actions_json =
        serde_json::to_string(&body.actions).map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(run_dry_run(
        &body.trigger_type,
        &condition_json,
        &actions_json,
        &mode,
        body.sample.as_ref(),
        None,
    )?))
}

async fn dry_run_saved(
    State(state): State<AppState>,
    user: AuthedUser,
    Path(rule_id): Path<String>,
    Json(body): Json<DryRunSavedRequest>,
) -> Result<Json<Value>, AppError> {
    let mut conn = state.db.conn();
    // Team scope from the rule row; outsiders 404.
    let mut args = crate::db::Args::new();
    args.s(&rule_id);
    let rule = conn
        .fetch_optional(
            "SELECT team_id, trigger_type, current_version FROM rules WHERE id = ?",
            args,
        )
        .await?
        .ok_or(AppError::NotFound("rule not found"))?;
    let membership =
        crate::authorization::get_membership(&mut conn, &rule.try_get::<String, _>("team_id")?, &user.id)
            .await?;
    require_manage_rules(membership.map(|m| m.role))?;

    let current_version = rule.try_get::<i64, _>("current_version")?;
    let version = body.version.unwrap_or(current_version);
    if version < 1 || version > current_version {
        return Err(rule_field_error(
            "version",
            format!("version {version} does not exist (current: {current_version})"),
        ));
    }

    let mut args = crate::db::Args::new();
    args.s(&rule_id).i(version);
    let version_row = conn
        .fetch_optional(
            "SELECT trigger_type, condition_json, actions_json FROM rule_versions \
             WHERE rule_id = ? AND version = ?",
            args,
        )
        .await?
        .ok_or(AppError::NotFound("rule version not found"))?;

    let mode = body.mode.as_deref().unwrap_or("validate").to_string();
    Ok(Json(run_dry_run(
        &version_row.try_get::<String, _>("trigger_type")?,
        &version_row.try_get::<String, _>("condition_json")?,
        &version_row.try_get::<String, _>("actions_json")?,
        &mode,
        body.sample.as_ref(),
        Some(version),
    )?))
}
