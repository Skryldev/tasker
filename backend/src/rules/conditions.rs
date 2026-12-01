//! Typed condition DSL for the Rules Engine.
//!
//! A condition is a bounded, declarative tree over a fixed field registry.
//! There is no evaluation of arbitrary expressions, scripts, SQL fragments,
//! or user code: the AST is closed, strictly deserialized (unknown fields are
//! rejected), typed against the existing Tasker domain enums, and evaluated
//! deterministically with no side effects.
//!
//! JSON grammar (shape-keyed, like the rest of the DSL):
//!
//! ```json
//! {"all": [ <condition>, ... ]}
//! {"any": [ <condition>, ... ]}
//! {"not": <condition>}
//! {"field": "task.status", "op": "EQ", "value": "todo"}
//! {"field": "task.status", "op": "IN", "values": ["todo", "in_progress"]}
//! ```
//!
//! Comparison semantics are total two-valued logic (no SQL-style UNKNOWN):
//!
//! - `EQ`: field equals the literal; a `null` literal matches a missing
//!   field (`EQ null` ⇔ is-null).
//! - `NEQ`: negation of `EQ` (`NEQ null` ⇔ is-not-null).
//! - `IN`: a missing field never matches (`false`); lists reject `null`
//!   entries at validation time.
//! - `NOT_IN`: negation of `IN`; a missing field is not in any list
//!   (`true`).
//!
//! There are no implicit coercions: comparing a status field against a
//! UUID-shaped value is a validation error, not a silent `false`. Equality
//! within a closed enum domain (status/priority) is canonical string
//! equality — both sides are constrained to the same `tasks::STATUSES` /
//! `tasks::PRIORITIES` vocabulary (DB CHECK constraints guarantee stored
//! values are canonical), so no case or whitespace variance is possible.
//! There are no numeric fields in the initial registry, hence no numeric
//! comparison operators.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::error::FieldError;
use crate::tasks::{PRIORITIES, STATUSES};

use super::RuleError;
use super::limits;

// ---------------------------------------------------------------------------
// Field registry
// ---------------------------------------------------------------------------

/// A condition field. The registry is closed; unknown field names are
/// rejected at validation time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Field {
    TaskStatus,
    TaskPriority,
    TaskAssigneeId,
    TaskReporterId,
    EventActorId,
    EventPreviousStatus,
    EventNewStatus,
    EventPreviousPriority,
    EventNewPriority,
    IntegrationProvider,
    IntegrationEventType,
    IntegrationBranch,
    IntegrationRepository,
    IntegrationActor,
    IntegrationCommitCount,
    ScheduleScheduleId,
    ScheduleOccurrenceAt,
    ScheduleFiring,
}

impl Field {
    pub(crate) fn parse(s: &str) -> Option<Self> {
        match s {
            "task.status" => Some(Self::TaskStatus),
            "task.priority" => Some(Self::TaskPriority),
            "task.assignee_id" => Some(Self::TaskAssigneeId),
            "task.reporter_id" => Some(Self::TaskReporterId),
            "event.actor_id" => Some(Self::EventActorId),
            "event.previous_status" => Some(Self::EventPreviousStatus),
            "event.new_status" => Some(Self::EventNewStatus),
            "event.previous_priority" => Some(Self::EventPreviousPriority),
            "event.new_priority" => Some(Self::EventNewPriority),
            "integration.provider" => Some(Self::IntegrationProvider),
            "integration.event_type" => Some(Self::IntegrationEventType),
            "integration.branch" => Some(Self::IntegrationBranch),
            "integration.repository" => Some(Self::IntegrationRepository),
            "integration.actor" => Some(Self::IntegrationActor),
            "integration.commit_count" => Some(Self::IntegrationCommitCount),
            "schedule.schedule_id" => Some(Self::ScheduleScheduleId),
            "schedule.occurrence_at" => Some(Self::ScheduleOccurrenceAt),
            "schedule.firing" => Some(Self::ScheduleFiring),
            _ => None,
        }
    }

    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TaskStatus => "task.status",
            Self::TaskPriority => "task.priority",
            Self::TaskAssigneeId => "task.assignee_id",
            Self::TaskReporterId => "task.reporter_id",
            Self::EventActorId => "event.actor_id",
            Self::EventPreviousStatus => "event.previous_status",
            Self::EventNewStatus => "event.new_status",
            Self::EventPreviousPriority => "event.previous_priority",
            Self::EventNewPriority => "event.new_priority",
            Self::IntegrationProvider => "integration.provider",
            Self::IntegrationEventType => "integration.event_type",
            Self::IntegrationBranch => "integration.branch",
            Self::IntegrationRepository => "integration.repository",
            Self::IntegrationActor => "integration.actor",
            Self::IntegrationCommitCount => "integration.commit_count",
            Self::ScheduleScheduleId => "schedule.schedule_id",
            Self::ScheduleOccurrenceAt => "schedule.occurrence_at",
            Self::ScheduleFiring => "schedule.firing",
        }
    }

    /// Every registry field allowed in a trigger namespace (closed list;
    /// used by the dry-run sample validator).
    #[must_use]
    pub fn all_for_namespace(namespace: super::events::TriggerNamespace) -> &'static [Field] {
        const TASK: &[Field] = &[
            Field::TaskStatus,
            Field::TaskPriority,
            Field::TaskAssigneeId,
            Field::TaskReporterId,
            Field::EventActorId,
            Field::EventPreviousStatus,
            Field::EventNewStatus,
            Field::EventPreviousPriority,
            Field::EventNewPriority,
        ];
        const INTEGRATION: &[Field] = &[
            Field::IntegrationProvider,
            Field::IntegrationEventType,
            Field::IntegrationBranch,
            Field::IntegrationRepository,
            Field::IntegrationActor,
            Field::IntegrationCommitCount,
        ];
        const SCHEDULE: &[Field] = &[
            Field::ScheduleScheduleId,
            Field::ScheduleOccurrenceAt,
            Field::ScheduleFiring,
        ];
        match namespace {
            super::events::TriggerNamespace::Integration => INTEGRATION,
            super::events::TriggerNamespace::Schedule => SCHEDULE,
            // The task namespace is the default for every trigger kind that
            // is not integration- or schedule-scoped.
            super::events::TriggerNamespace::Task => TASK,
        }
    }

    /// Whether the field belongs to the integration namespace.
    #[must_use]
    pub fn is_integration(self) -> bool {
        self.namespace() == super::events::TriggerNamespace::Integration
    }

    /// Which condition namespace the field belongs to (Increment 20: the
    /// schedule namespace joins task and integration).
    #[must_use]
    pub fn namespace(self) -> super::events::TriggerNamespace {
        match self {
            Self::IntegrationProvider
            | Self::IntegrationEventType
            | Self::IntegrationBranch
            | Self::IntegrationRepository
            | Self::IntegrationActor
            | Self::IntegrationCommitCount => super::events::TriggerNamespace::Integration,
            Self::ScheduleScheduleId | Self::ScheduleOccurrenceAt | Self::ScheduleFiring => {
                super::events::TriggerNamespace::Schedule
            }
            _ => super::events::TriggerNamespace::Task,
        }
    }

    /// The value domain a field draws from; operands are type-checked
    /// against it.
    fn kind(self) -> ValueKind {
        match self {
            Self::TaskStatus | Self::EventPreviousStatus | Self::EventNewStatus => {
                ValueKind::Status
            }
            Self::TaskPriority | Self::EventPreviousPriority | Self::EventNewPriority => {
                ValueKind::Priority
            }
            Self::TaskAssigneeId | Self::TaskReporterId | Self::EventActorId => ValueKind::Uuid,
            Self::IntegrationProvider
            | Self::IntegrationEventType
            | Self::IntegrationBranch
            | Self::IntegrationRepository
            | Self::IntegrationActor
            | Self::IntegrationCommitCount
            | Self::ScheduleScheduleId
            | Self::ScheduleOccurrenceAt
            | Self::ScheduleFiring => ValueKind::Text,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ValueKind {
    Status,
    Priority,
    Uuid,
    Text,
}

// ---------------------------------------------------------------------------
// Typed AST
// ---------------------------------------------------------------------------

/// A validated operand value. Enum literals hold the canonical `&'static str`
/// from the domain arrays; UUID literals are normalized (lowercase,
/// hyphenated) so comparisons are deterministic.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scalar {
    Null,
    Status(&'static str),
    Priority(&'static str),
    Uuid(String),
    Text(String),
}

impl Scalar {
    fn as_str(&self) -> Option<&str> {
        match self {
            Self::Null => None,
            Self::Status(s) | Self::Priority(s) => Some(s),
            Self::Uuid(u) | Self::Text(u) => Some(u),
        }
    }
}

/// The right-hand side of a comparison: one value for `EQ`/`NEQ`, a
/// non-empty list for `IN`/`NOT_IN`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Operand {
    One(Scalar),
    Many(Vec<Scalar>),
}

/// Comparison operators. No numeric operators exist because the initial
/// field registry has no numeric fields.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmpOp {
    Eq,
    Neq,
    In,
    NotIn,
}

impl CmpOp {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Eq => "EQ",
            Self::Neq => "NEQ",
            Self::In => "IN",
            Self::NotIn => "NOT_IN",
        }
    }
}

/// A single field comparison.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Compare {
    pub field: Field,
    pub op: CmpOp,
    pub operand: Operand,
}

/// A validated condition tree. Constructed only through
/// [`Condition::from_json_str`], which enforces every structural and typing
/// limit before an instance can exist.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Condition {
    All(Vec<Condition>),
    Any(Vec<Condition>),
    Not(Box<Condition>),
    Compare(Compare),
}

// ---------------------------------------------------------------------------
// Raw (strict) deserialization
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AllRaw {
    all: Vec<ConditionRaw>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct AnyRaw {
    any: Vec<ConditionRaw>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NotRaw {
    not: Box<ConditionRaw>,
}

/// Distinguishes an explicit JSON `null` operand from a missing key: serde
/// maps `null` to `None` for plain `Option<Value>` fields, which would
/// silently turn a missing operand into `EQ null`.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum RawScalar {
    Null(()),
    Val(Value),
}

/// Deserialize the `value` key preserving explicit nulls: `Option<T>`
/// itself collapses JSON `null` to `None` before the inner type is consulted.
fn raw_scalar_from_option<'de, D>(deserializer: D) -> Result<Option<RawScalar>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(Some(match value {
        Value::Null => RawScalar::Null(()),
        other => RawScalar::Val(other),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CompareRaw {
    field: String,
    op: CmpOpRaw,
    #[serde(default, deserialize_with = "raw_scalar_from_option")]
    value: Option<RawScalar>,
    #[serde(default)]
    values: Option<Vec<Value>>,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Deserialize)]
enum CmpOpRaw {
    #[serde(rename = "EQ")]
    Eq,
    #[serde(rename = "NEQ")]
    Neq,
    #[serde(rename = "IN")]
    In,
    #[serde(rename = "NOT_IN")]
    NotIn,
}

impl CmpOpRaw {
    fn as_str(self) -> &'static str {
        match self {
            Self::Eq => "EQ",
            Self::Neq => "NEQ",
            Self::In => "IN",
            Self::NotIn => "NOT_IN",
        }
    }
}

/// Untagged: each variant's shape is its own discriminator; unknown keys
/// fail every variant (strict).
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ConditionRaw {
    All(AllRaw),
    Any(AnyRaw),
    Not(NotRaw),
    Cmp(CompareRaw),
}

// ---------------------------------------------------------------------------
// Validation (raw -> typed)
// ---------------------------------------------------------------------------

fn find_status(s: &str) -> Option<&'static str> {
    STATUSES.iter().copied().find(|c| *c == s)
}

fn find_priority(s: &str) -> Option<&'static str> {
    PRIORITIES.iter().copied().find(|c| *c == s)
}

fn scalar_from_string(s: &str, kind: ValueKind) -> Result<Scalar, String> {
    match kind {
        ValueKind::Status => find_status(s)
            .map(Scalar::Status)
            .ok_or_else(|| format!("unknown status `{s}`; expected one of {STATUSES:?}")),
        ValueKind::Priority => find_priority(s)
            .map(Scalar::Priority)
            .ok_or_else(|| format!("unknown priority `{s}`; expected one of {PRIORITIES:?}")),
        ValueKind::Uuid => Uuid::parse_str(s)
            .map(|u| Scalar::Uuid(u.to_string()))
            .map_err(|_| format!("malformed UUID `{s}`")),
        // Integration condition fields are free text (provider names,
        // branches, repositories, actor logins, event types).
        ValueKind::Text => {
            // Bounded per the Task 1 architecture: integration text operands
            // (provider names, branches, repos, actor logins) cap at 255
            // characters — mirroring the users table convention.
            if s.chars().count() > 255 {
                return Err("text operand exceeds 255 characters".to_string());
            }
            Ok(Scalar::Text(s.to_string()))
        }
    }
}

fn scalar_from_value(raw: &Value, kind: ValueKind) -> Result<Scalar, String> {
    match raw {
        Value::Null => Ok(Scalar::Null),
        Value::String(s) => scalar_from_string(s, kind),
        _ => Err("operand must be a string or null".to_string()),
    }
}

fn build_compare(
    raw: &CompareRaw,
    namespace: super::events::TriggerNamespace,
) -> Result<Compare, FieldError> {
    let fe = |message: String| FieldError::new("condition", message);
    let field = Field::parse(&raw.field)
        .ok_or_else(|| fe(format!("unknown condition field `{}`", raw.field)))?;
    // Namespace consistency: task triggers validate against task fields,
    // integration triggers against integration fields. A mixed condition is
    // rejected at write time — it could never be evaluated.
    let field_namespace = field.namespace();
    if field_namespace != namespace {
        return Err(fe(format!(
            "field `{}` belongs to the {} namespace and cannot be used by a {} rule",
            raw.field,
            match field_namespace {
                super::events::TriggerNamespace::Task => "task",
                super::events::TriggerNamespace::Integration => "integration",
                super::events::TriggerNamespace::Schedule => "schedule",
            },
            match namespace {
                super::events::TriggerNamespace::Task => "task",
                super::events::TriggerNamespace::Integration => "integration",
                super::events::TriggerNamespace::Schedule => "schedule",
            },
        )));
    }
    let op_name = raw.op.as_str();
    let operand = match raw.op {
        CmpOpRaw::Eq | CmpOpRaw::Neq => {
            if raw.values.is_some() {
                return Err(fe(format!(
                    "operator {op_name} takes `value`, not `values`"
                )));
            }
            let value = raw
                .value
                .as_ref()
                .ok_or_else(|| fe(format!("operator {op_name} requires a `value` operand")))?;
            let scalar = match value {
                RawScalar::Null(()) => Scalar::Null,
                RawScalar::Val(v) => scalar_from_value(v, field.kind()).map_err(fe)?,
            };
            Operand::One(scalar)
        }
        CmpOpRaw::In | CmpOpRaw::NotIn => {
            if raw.value.is_some() {
                return Err(fe(format!(
                    "operator {op_name} takes `values`, not `value`"
                )));
            }
            let values = raw
                .values
                .as_ref()
                .ok_or_else(|| fe(format!("operator {op_name} requires a `values` operand")))?;
            if values.is_empty() {
                return Err(fe(format!(
                    "operator {op_name} requires a non-empty `values` list"
                )));
            }
            if values.len() > limits::CONDITION_IN_VALUES_MAX {
                return Err(fe(format!(
                    "`values` list exceeds the maximum of {} entries",
                    limits::CONDITION_IN_VALUES_MAX
                )));
            }
            let mut list = Vec::with_capacity(values.len());
            for v in values {
                match v {
                    Value::Null => {
                        return Err(fe("`values` entries must not be null".to_string()));
                    }
                    Value::String(s) => {
                        list.push(scalar_from_string(s, field.kind()).map_err(fe)?);
                    }
                    _ => {
                        return Err(fe("`values` entries must be strings".to_string()));
                    }
                }
            }
            Operand::Many(list)
        }
    };
    Ok(Compare {
        field,
        op: match raw.op {
            CmpOpRaw::Eq => CmpOp::Eq,
            CmpOpRaw::Neq => CmpOp::Neq,
            CmpOpRaw::In => CmpOp::In,
            CmpOpRaw::NotIn => CmpOp::NotIn,
        },
        operand,
    })
}

fn build_condition(
    raw: &ConditionRaw,
    depth: usize,
    nodes: &mut usize,
    namespace: super::events::TriggerNamespace,
) -> Result<Condition, FieldError> {
    if depth > limits::CONDITION_MAX_DEPTH {
        return Err(FieldError::new(
            "condition",
            format!(
                "condition nesting exceeds the maximum depth of {}",
                limits::CONDITION_MAX_DEPTH
            ),
        ));
    }
    *nodes += 1;
    if *nodes > limits::CONDITION_MAX_NODES {
        return Err(FieldError::new(
            "condition",
            format!(
                "condition exceeds the maximum of {} nodes",
                limits::CONDITION_MAX_NODES
            ),
        ));
    }
    match raw {
        ConditionRaw::All(r) => {
            if r.all.is_empty() {
                return Err(FieldError::new(
                    "condition",
                    "`all` must contain at least one condition",
                ));
            }
            let inner = r
                .all
                .iter()
                .map(|c| build_condition(c, depth + 1, nodes, namespace))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Condition::All(inner))
        }
        ConditionRaw::Any(r) => {
            if r.any.is_empty() {
                return Err(FieldError::new(
                    "condition",
                    "`any` must contain at least one condition",
                ));
            }
            let inner = r
                .any
                .iter()
                .map(|c| build_condition(c, depth + 1, nodes, namespace))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Condition::Any(inner))
        }
        ConditionRaw::Not(r) => {
            let inner = build_condition(&r.not, depth + 1, nodes, namespace)?;
            Ok(Condition::Not(Box::new(inner)))
        }
        ConditionRaw::Cmp(r) => build_compare(r, namespace).map(Condition::Compare),
    }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

impl Condition {
    /// Parse and fully validate a serialized condition for a **task** rule
    /// (task/event fields only). See [`Self::from_json_str_for`] for the
    /// namespace selection contract.
    ///
    /// The serialized-size gate runs *before* parsing so oversized input can
    /// never reach the deserializer; `serde_json`'s default 128-level
    /// recursion limit additionally bounds parser stack depth for deep
    /// nesting, after which the tree limits take over.
    pub fn from_json_str(json: &str) -> Result<Self, RuleError> {
        Self::from_json_str_for(json, crate::rules::events::TriggerNamespace::Task)
    }

    /// Parse and fully validate a serialized condition bound to a trigger
    /// namespace: task triggers validate against task/event fields,
    /// integration triggers against integration fields. Mixed conditions are
    /// rejected at write time — they could never be evaluated.
    ///
    /// The serialized-size gate runs *before* parsing so oversized input can
    /// never reach the deserializer.
    pub fn from_json_str_for(
        json: &str,
        namespace: super::events::TriggerNamespace,
    ) -> Result<Self, RuleError> {
        if json.chars().count() > limits::CONDITION_JSON_MAX_CHARS {
            return Err(RuleError(vec![FieldError::new(
                "condition",
                format!(
                    "condition JSON exceeds the maximum serialized size of {} characters",
                    limits::CONDITION_JSON_MAX_CHARS
                ),
            )]));
        }
        let raw: ConditionRaw = serde_json::from_str(json)
            .map_err(|e| RuleError(vec![FieldError::new("condition", e.to_string())]))?;
        let mut nodes = 0usize;
        let condition = build_condition(&raw, 1, &mut nodes, namespace).map_err(RuleError::from)?;
        // The canonical (compact, key-ordered) form is stored at rest; it
        // must itself respect the cap. Canonical output is derived from the
        // same input that passed the gate, so this is a defensive check.
        let canonical_len = condition.to_json_str().chars().count();
        if canonical_len > limits::CONDITION_JSON_MAX_CHARS {
            return Err(RuleError(vec![FieldError::new(
                "condition",
                format!(
                    "canonical condition JSON exceeds the maximum serialized size of {} characters",
                    limits::CONDITION_JSON_MAX_CHARS
                ),
            )]));
        }
        Ok(condition)
    }

    /// Canonical JSON representation used for storage and rule versions.
    #[must_use]
    pub fn to_json_value(&self) -> Value {
        match self {
            Self::All(inner) => Value::Object(single("all", array_value(inner))),
            Self::Any(inner) => Value::Object(single("any", array_value(inner))),
            Self::Not(inner) => Value::Object(single("not", inner.to_json_value())),
            Self::Compare(c) => {
                let mut map = Map::new();
                map.insert("field".into(), Value::String(c.field.as_str().into()));
                map.insert("op".into(), Value::String(c.op.as_str().into()));
                match &c.operand {
                    Operand::One(scalar) => {
                        map.insert("value".into(), scalar_to_value(scalar));
                    }
                    Operand::Many(list) => {
                        map.insert(
                            "values".into(),
                            Value::Array(list.iter().map(scalar_to_value).collect()),
                        );
                    }
                }
                Value::Object(map)
            }
        }
    }

    #[must_use]
    pub fn to_json_str(&self) -> String {
        serde_json::to_string(&self.to_json_value())
            .expect("serializing a validated condition Value cannot fail")
    }

    /// Deterministic, side-effect-free evaluation. Infallible by design:
    /// every field/operator/value combination the validator admits has a
    /// defined boolean result (see the module docs for the semantics).
    ///
    /// Delegates to [`Self::evaluate_traced`]: one semantic source for both
    /// the boolean result and the dry-run trace (Increment 19), so the two
    /// can never diverge. The trace allocation is bounded by the validated
    /// node cap (100) and negligible next to the surrounding DB transaction.
    #[must_use]
    pub fn evaluate(&self, ctx: &EvalContext<'_>) -> bool {
        self.evaluate_traced(ctx).0
    }

    /// Registry field keys referenced anywhere in the tree (insertion
    /// order, duplicates kept for warning completeness).
    #[must_use]
    pub fn referenced_fields(&self) -> Vec<&'static str> {
        let mut out = Vec::new();
        self.collect_fields(&mut out);
        out
    }

    fn collect_fields(&self, out: &mut Vec<&'static str>) {
        match self {
            Self::All(inner) | Self::Any(inner) => {
                for c in inner {
                    c.collect_fields(out);
                }
            }
            Self::Not(inner) => inner.collect_fields(out),
            Self::Compare(c) => out.push(c.field.as_str()),
        }
    }

    /// Evaluation with a per-node explanation of the outcome. Identical
    /// short-circuiting semantics to [`Self::evaluate`].
    #[must_use]
    pub fn evaluate_traced(&self, ctx: &EvalContext<'_>) -> (bool, EvalTrace) {
        match self {
            Self::All(inner) => {
                let mut result = true;
                let mut children = Vec::with_capacity(inner.len());
                for c in inner {
                    let (matched, trace) = c.evaluate_traced(ctx);
                    children.push(trace);
                    if !matched {
                        result = false;
                        break;
                    }
                }
                (result, EvalTrace::All { result, children })
            }
            Self::Any(inner) => {
                let mut result = false;
                let mut children = Vec::with_capacity(inner.len());
                for c in inner {
                    let (matched, trace) = c.evaluate_traced(ctx);
                    children.push(trace);
                    if matched {
                        result = true;
                        break;
                    }
                }
                (result, EvalTrace::Any { result, children })
            }
            Self::Not(inner) => {
                let (matched, child) = inner.evaluate_traced(ctx);
                (
                    false_on_negate(matched),
                    EvalTrace::Not {
                        result: !matched,
                        child: Box::new(child),
                    },
                )
            }
            Self::Compare(c) => c.evaluate_traced(ctx),
        }
    }
}

/// `NOT` of a possibly short-circuited child. Kept as a function to make
/// the (trivial) inversion explicit at both call sites.
fn false_on_negate(matched: bool) -> bool {
    !matched
}

/// Per-node evaluation trace (Increment 19 dry run). Mirrors the condition
/// tree; `result` is the node's boolean outcome under the simulation
/// context. Compare leaves carry the resolved context value so the UI can
/// show *why* a comparison matched or missed — no payload content, only
/// registry field values (bounded text).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EvalTrace {
    All {
        result: bool,
        children: Vec<EvalTrace>,
    },
    Any {
        result: bool,
        children: Vec<EvalTrace>,
    },
    Not {
        result: bool,
        child: Box<EvalTrace>,
    },
    Compare {
        result: bool,
        field: &'static str,
        op: &'static str,
        /// What the operand side of the comparison holds.
        operand: Option<String>,
        values: Option<Vec<String>>,
        /// The value the simulation context resolved for the field.
        context: Option<String>,
    },
}

fn single(key: &str, value: Value) -> Map<String, Value> {
    let mut map = Map::new();
    map.insert(key.into(), value);
    map
}

fn array_value(inner: &[Condition]) -> Value {
    Value::Array(inner.iter().map(Condition::to_json_value).collect())
}

fn scalar_to_value(scalar: &Scalar) -> Value {
    match scalar {
        Scalar::Null => Value::Null,
        Scalar::Status(s) | Scalar::Priority(s) => Value::String((*s).into()),
        Scalar::Uuid(u) => Value::String(u.clone()),
        Scalar::Text(t) => Value::String(t.clone()),
    }
}

impl Compare {
    fn scalar_matches(scalar: &Scalar, value: Option<&str>) -> bool {
        match scalar {
            Scalar::Null => value.is_none(),
            Scalar::Status(s) | Scalar::Priority(s) => value.is_some_and(|v| v == *s),
            Scalar::Uuid(u) => value.is_some_and(|v| v == u),
            Scalar::Text(t) => value.is_some_and(|v| v == t),
        }
    }

    fn evaluate(&self, ctx: &EvalContext<'_>) -> bool {
        let value = ctx.field_value(self.field);
        match &self.operand {
            Operand::One(scalar) => {
                let matched = Self::scalar_matches(scalar, value);
                match self.op {
                    CmpOp::Eq => matched,
                    CmpOp::Neq => !matched,
                    // IN/NOT_IN with a single-value operand is unreachable
                    // (the validator enforces the operand shape per op).
                    CmpOp::In | CmpOp::NotIn => false,
                }
            }
            Operand::Many(list) => {
                let contains = value.is_some_and(|v| {
                    list.iter()
                        .any(|scalar| scalar.as_str().is_some_and(|s| s == v))
                });
                match self.op {
                    CmpOp::In => contains,
                    CmpOp::NotIn => !contains,
                    // EQ/NEQ with a list operand is unreachable.
                    CmpOp::Eq | CmpOp::Neq => false,
                }
            }
        }
    }
}

impl Compare {
    fn evaluate_traced(&self, ctx: &EvalContext<'_>) -> (bool, EvalTrace) {
        let result = self.evaluate(ctx);
        let context = ctx
            .field_value(self.field)
            .map(std::string::ToString::to_string);
        let (operand, values) = match &self.operand {
            // `Scalar::as_str` is None for Null, which serializes as a null operand.
            Operand::One(scalar) => (scalar.as_str().map(std::string::ToString::to_string), None),
            Operand::Many(list) => (
                None,
                Some(
                    list.iter()
                        .filter_map(|s| s.as_str().map(std::string::ToString::to_string))
                        .collect::<Vec<_>>(),
                ),
            ),
        };
        (
            result,
            EvalTrace::Compare {
                result,
                field: self.field.as_str(),
                op: self.op.as_str(),
                operand,
                values,
                context,
            },
        )
    }
}

/// The `schedule.*` condition values for one scheduled occurrence
/// (Increment 20). `firing` is the constant `"true"` so a schedule rule can
/// express always-fire as an ordinary comparison; `occurrence_at` is the
/// ISO-8601 UTC instant the occurrence represents.
#[derive(Debug, Clone, Copy)]
pub struct ScheduleEvalContext<'a> {
    pub schedule_id: &'a str,
    pub occurrence_at: &'a str,
    pub firing: &'a str,
}

/// Owned counterpart for the dry-run simulation context.
#[derive(Debug, Clone)]
pub struct ScheduleEvalOwned {
    pub schedule_id: String,
    pub occurrence_at: String,
}

impl ScheduleEvalOwned {
    #[must_use]
    pub fn borrow(&self) -> ScheduleEvalContext<'_> {
        ScheduleEvalContext {
            schedule_id: &self.schedule_id,
            occurrence_at: &self.occurrence_at,
            firing: "true",
        }
    }
}

/// The immutable facts a rule evaluation observes. All strings are canonical
/// database values; optional fields are `None` when absent (nullable column
/// or not applicable to the event's trigger type).
#[derive(Debug, Clone, Copy)]
pub struct EvalContext<'a> {
    pub task_status: &'a str,
    pub task_priority: &'a str,
    pub task_assignee_id: Option<&'a str>,
    pub task_reporter_id: Option<&'a str>,
    pub event_actor_id: Option<&'a str>,
    pub event_previous_status: Option<&'a str>,
    pub event_new_status: Option<&'a str>,
    pub event_previous_priority: Option<&'a str>,
    pub event_new_priority: Option<&'a str>,
    pub event_trigger: super::TriggerType,
    pub event_origin: super::EventOrigin,
    pub event_causing_execution_id: Option<&'a str>,
    /// Taskless integration context (Phase 8B, Task 5): present ONLY on the
    /// integration-event evaluation path, where namespace-consistency
    /// validation guarantees integration rules never read task fields.
    pub integration: Option<IntegrationEvalContext<'a>>,
    /// Scheduled-occurrence context (Increment 20): present ONLY on the
    /// scheduler firing path, where namespace-consistency validation
    /// guarantees schedule rules never read task or integration fields.
    pub schedule: Option<ScheduleEvalContext<'a>>,
}

/// The `integration.*` condition values for one integration event, resolved
/// from the normalized snapshot the webhook worker persisted. Numeric fields
/// (`commit_count`) arrive as their string form — condition scalars are
/// bounded text.
/// Owned counterpart of [`IntegrationEvalContext`] for the dry-run
/// simulation context (the sample outlives the borrow differently than the
/// engine's event snapshot).
#[derive(Debug, Clone)]
pub struct IntegrationEvalOwned {
    pub provider: String,
    pub event_type: String,
    pub branch: Option<String>,
    pub repository: Option<String>,
    pub actor: Option<String>,
    pub commit_count: Option<String>,
}

impl IntegrationEvalOwned {
    #[must_use]
    pub fn borrow(&self) -> IntegrationEvalContext<'_> {
        IntegrationEvalContext {
            provider: &self.provider,
            event_type: &self.event_type,
            branch: self.branch.as_deref(),
            repository: self.repository.as_deref(),
            actor: self.actor.as_deref(),
            commit_count: self.commit_count.as_deref(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct IntegrationEvalContext<'a> {
    pub provider: &'a str,
    pub event_type: &'a str,
    pub branch: Option<&'a str>,
    pub repository: Option<&'a str>,
    pub actor: Option<&'a str>,
    pub commit_count: Option<&'a str>,
}

impl EvalContext<'_> {
    fn field_value(&self, field: Field) -> Option<&str> {
        match field {
            Field::TaskStatus => Some(self.task_status),
            Field::TaskPriority => Some(self.task_priority),
            Field::TaskAssigneeId => self.task_assignee_id,
            Field::TaskReporterId => self.task_reporter_id,
            Field::EventActorId => self.event_actor_id,
            Field::EventPreviousStatus => self.event_previous_status,
            Field::EventNewStatus => self.event_new_status,
            Field::EventPreviousPriority => self.event_previous_priority,
            Field::EventNewPriority => self.event_new_priority,
            // Integration fields (Phase 8B, Task 5) resolve from the
            // normalized snapshot carried on the integration path; absent
            // there, they evaluate to missing (None semantics).
            Field::IntegrationProvider => self.integration.as_ref().map(|i| i.provider),
            Field::IntegrationEventType => self.integration.as_ref().map(|i| i.event_type),
            Field::IntegrationBranch => self.integration.as_ref().and_then(|i| i.branch),
            Field::IntegrationRepository => self.integration.as_ref().and_then(|i| i.repository),
            Field::IntegrationActor => self.integration.as_ref().and_then(|i| i.actor),
            Field::IntegrationCommitCount => self.integration.as_ref().and_then(|i| i.commit_count),
            Field::ScheduleScheduleId => self.schedule.as_ref().map(|s| s.schedule_id),
            Field::ScheduleOccurrenceAt => self.schedule.as_ref().map(|s| s.occurrence_at),
            Field::ScheduleFiring => self.schedule.as_ref().map(|s| s.firing),
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> EvalContext<'static> {
        EvalContext {
            task_status: "todo",
            task_priority: "high",
            task_assignee_id: Some("00000000-0000-0000-0000-00000000000a"),
            task_reporter_id: None,
            event_actor_id: Some("00000000-0000-0000-0000-00000000000b"),
            event_previous_status: Some("backlog"),
            event_new_status: Some("todo"),
            event_previous_priority: Some("medium"),
            event_new_priority: Some("high"),
            event_trigger: super::super::TriggerType::TaskStatusChanged,
            event_origin: super::super::EventOrigin::User,
            event_causing_execution_id: None,
            integration: None,
            schedule: None,
        }
    }

    fn parse(json: &str) -> Condition {
        Condition::from_json_str(json).expect("valid condition")
    }

    fn leaf(field: &str, value: &str) -> String {
        format!("{{\"field\":\"{field}\",\"op\":\"EQ\",\"value\":\"{value}\"}}")
    }

    fn nested_all(depth: usize) -> String {
        let mut s = String::new();
        for _ in 0..depth {
            s.push_str("{\"all\":[");
        }
        s.push_str(&leaf("task.status", "todo"));
        for _ in 0..depth {
            s.push_str("]}");
        }
        s
    }

    // -- parsing and strictness ---------------------------------------------

    #[test]
    fn parses_simple_equality() {
        let c = parse(&leaf("task.status", "todo"));
        assert!(c.evaluate(&ctx()));
    }

    #[test]
    fn rejects_unknown_field() {
        let err = Condition::from_json_str(&leaf("task.title", "x")).unwrap_err();
        assert!(err.0[0].message.contains("unknown condition field"));
    }

    #[test]
    fn rejects_unknown_operator() {
        let json = "{\"field\":\"task.status\",\"op\":\"LIKE\",\"value\":\"todo\"}";
        assert!(Condition::from_json_str(json).is_err());
    }

    #[test]
    fn rejects_unknown_keys_in_every_variant() {
        for json in [
            "{\"field\":\"task.status\",\"op\":\"EQ\",\"value\":\"todo\",\"junk\":1}",
            "{\"all\":[],\"junk\":1}",
            "{\"any\":[],\"junk\":1}",
            "{\"not\":{\"field\":\"task.status\",\"op\":\"EQ\",\"value\":\"todo\"},\"junk\":1}",
        ] {
            assert!(Condition::from_json_str(json).is_err(), "{json}");
        }
    }

    #[test]
    fn rejects_malformed_json() {
        assert!(Condition::from_json_str("{\"field\":").is_err());
    }

    // -- typing --------------------------------------------------------------

    #[test]
    fn rejects_status_field_with_unknown_status_value() {
        let json = leaf("task.status", "archived");
        let err = Condition::from_json_str(&json).unwrap_err();
        assert!(err.0[0].message.contains("unknown status"));
    }

    #[test]
    fn rejects_priority_field_with_unknown_priority_value() {
        // Phase 12 WS2 made "critical" a valid priority level; "catastrophic"
        // remains outside the closed vocabulary.
        let json = leaf("task.priority", "catastrophic");
        assert!(
            Condition::from_json_str(&json).unwrap_err().0[0]
                .message
                .contains("unknown priority")
        );
    }

    #[test]
    fn rejects_uuid_field_with_non_uuid_value() {
        let json = leaf("task.assignee_id", "low");
        assert!(
            Condition::from_json_str(&json).unwrap_err().0[0]
                .message
                .contains("malformed UUID")
        );
    }

    #[test]
    fn rejects_non_string_operand() {
        let json = "{\"field\":\"task.status\",\"op\":\"EQ\",\"value\":42}";
        assert!(Condition::from_json_str(json).is_err());
    }

    #[test]
    fn normalizes_uuid_literals() {
        let json = leaf("task.assignee_id", "00000000-0000-0000-0000-00000000000A");
        let c = parse(&json);
        // Canonical form lowercases; comparison against the stored id hits.
        assert!(
            c.to_json_str()
                .contains("00000000-0000-0000-0000-00000000000a")
        );
        assert!(c.evaluate(&ctx()));
    }

    #[test]
    fn rejects_operand_shape_violations() {
        for json in [
            // EQ with a list operand
            "{\"field\":\"task.status\",\"op\":\"EQ\",\"values\":[\"todo\"]}",
            // IN with a single operand
            "{\"field\":\"task.status\",\"op\":\"IN\",\"value\":\"todo\"}",
            // EQ without any operand
            "{\"field\":\"task.status\",\"op\":\"EQ\"}",
            // IN without operands
            "{\"field\":\"task.status\",\"op\":\"IN\"}",
        ] {
            assert!(Condition::from_json_str(json).is_err(), "{json}");
        }
    }

    // -- null and IN semantics ----------------------------------------------

    #[test]
    fn null_semantics_for_assignee_field() {
        let ctx = ctx();
        // assignee_id is Some in ctx, reporter_id is None.
        assert!(
            parse("{\"field\":\"task.assignee_id\",\"op\":\"NEQ\",\"value\":null}").evaluate(&ctx)
        );
        assert!(
            !parse("{\"field\":\"task.assignee_id\",\"op\":\"EQ\",\"value\":null}").evaluate(&ctx)
        );
        // Missing field: EQ null matches, NEQ null does not.
        assert!(
            parse("{\"field\":\"task.reporter_id\",\"op\":\"EQ\",\"value\":null}").evaluate(&ctx)
        );
        assert!(
            !parse("{\"field\":\"task.reporter_id\",\"op\":\"NEQ\",\"value\":null}").evaluate(&ctx)
        );
        // IN on a missing field is false; NOT_IN on a missing field is true.
        let in_list = "{\"field\":\"task.reporter_id\",\"op\":\"IN\",\"values\":[\"00000000-0000-0000-0000-00000000000a\"]}";
        let not_in_list = in_list.replace("\"IN\"", "\"NOT_IN\"");
        assert!(!parse(in_list).evaluate(&ctx));
        assert!(parse(&not_in_list).evaluate(&ctx));
    }

    #[test]
    fn in_and_not_in_over_lists() {
        let ctx = ctx();
        let json =
            "{\"field\":\"task.status\",\"op\":\"IN\",\"values\":[\"todo\",\"in_progress\"]}";
        assert!(parse(json).evaluate(&ctx));
        assert!(!parse(&json.replace("\"IN\"", "\"NOT_IN\"")).evaluate(&ctx));
    }

    #[test]
    fn rejects_null_entries_and_empty_or_oversized_lists() {
        assert!(
            Condition::from_json_str("{\"field\":\"task.status\",\"op\":\"IN\",\"values\":[]}")
                .is_err()
        );
        assert!(
            Condition::from_json_str("{\"field\":\"task.status\",\"op\":\"IN\",\"values\":[null]}")
                .is_err()
        );
        let values: Vec<String> = (0..=16).map(|_| "\"todo\"".to_string()).collect();
        let json = format!(
            "{{\"field\":\"task.status\",\"op\":\"IN\",\"values\":[{}]}}",
            values.join(",")
        );
        assert!(Condition::from_json_str(&json).is_err());
    }

    // -- structural limits ---------------------------------------------------

    #[test]
    fn enforces_depth_limit() {
        let ok = nested_all(limits::CONDITION_MAX_DEPTH - 1);
        assert!(Condition::from_json_str(&ok).is_ok());
        let too_deep = nested_all(limits::CONDITION_MAX_DEPTH);
        let err = Condition::from_json_str(&too_deep).unwrap_err();
        assert!(err.0[0].message.contains("maximum depth"));
    }

    #[test]
    fn parses_large_but_bounded_trees() {
        // The serialized-size cap (4000 chars) binds before the node cap for
        // this grammar: the smallest legal leaf is ~48 chars, so ~80 leaves
        // fit but 100 do not. The node cap remains defense-in-depth and is
        // exercised directly in enforces_node_limit.
        let leaves: Vec<String> = (0..80).map(|_| leaf("task.status", "todo")).collect();
        let json = format!("{{\"any\":[{}]}}", leaves.join(","));
        assert!(json.chars().count() <= limits::CONDITION_JSON_MAX_CHARS);
        assert!(Condition::from_json_str(&json).is_ok());
    }

    #[test]
    fn enforces_node_limit() {
        // Drive build_condition directly: 100 nodes pass, 101 fail.
        let raw_leaf = || {
            ConditionRaw::Cmp(CompareRaw {
                field: "task.status".into(),
                op: CmpOpRaw::Eq,
                value: Some(RawScalar::Val(Value::String("todo".into()))),
                values: None,
            })
        };
        let build_raw = |count: usize| {
            ConditionRaw::Any(AnyRaw {
                any: (0..count).map(|_| raw_leaf()).collect(),
            })
        };
        let mut nodes = 0usize;
        let ok = build_condition(
            &build_raw(limits::CONDITION_MAX_NODES - 1),
            1,
            &mut nodes,
            crate::rules::events::TriggerNamespace::Task,
        );
        assert!(ok.is_ok());
        let mut nodes = 0usize;
        let err = build_condition(
            &build_raw(limits::CONDITION_MAX_NODES),
            1,
            &mut nodes,
            crate::rules::events::TriggerNamespace::Task,
        )
        .expect_err("exceeds node cap");
        assert!(err.message.contains("maximum of 100 nodes"));
    }

    #[test]
    fn rejects_empty_groups() {
        for json in ["{\"all\":[]}", "{\"any\":[]}"] {
            assert!(Condition::from_json_str(json).is_err(), "{json}");
        }
    }

    #[test]
    fn oversized_input_is_rejected_before_parsing() {
        let json = format!(
            "{{\"field\":\"task.status\",\"op\":\"EQ\",\"value\":\"{}\"}}",
            "a".repeat(limits::CONDITION_JSON_MAX_CHARS)
        );
        let err = Condition::from_json_str(&json).unwrap_err();
        assert!(err.0[0].message.contains("maximum serialized size"));
    }

    // -- evaluation over the full field registry ------------------------------

    #[test]
    fn evaluates_every_registered_field() {
        let ctx = ctx();
        // (field, the context's actual value, an alternative same-kind value
        // that must not match). task.reporter_id is None in ctx and is
        // covered by the null-semantics test.
        let assignee = "00000000-0000-0000-0000-00000000000a";
        let actor = "00000000-0000-0000-0000-00000000000b";
        let cases: Vec<(&str, &str, &str)> = vec![
            ("task.status", "todo", "in_progress"),
            ("task.priority", "high", "low"),
            ("task.assignee_id", assignee, actor),
            ("event.actor_id", actor, assignee),
            ("event.previous_status", "backlog", "todo"),
            ("event.new_status", "todo", "backlog"),
            ("event.previous_priority", "medium", "high"),
            ("event.new_priority", "high", "medium"),
        ];
        for (field, hit, miss) in cases {
            assert!(parse(&leaf(field, hit)).evaluate(&ctx), "{field} EQ hit");
            assert!(!parse(&leaf(field, miss)).evaluate(&ctx), "{field} EQ miss");
        }
    }

    #[test]
    fn logical_operators_compose() {
        let ctx = ctx();
        let status_todo = leaf("task.status", "todo");
        let priority_low = leaf("task.priority", "low");
        let all = format!("{{\"all\":[{status_todo},{priority_low}]}}");
        let any = format!("{{\"any\":[{status_todo},{priority_low}]}}");
        let not = format!("{{\"not\":{priority_low}}}");
        assert!(!parse(&all).evaluate(&ctx));
        assert!(parse(&any).evaluate(&ctx));
        // ctx.priority is `high`; NOT(low) is true.
        assert!(parse(&not).evaluate(&ctx));
        let not_not = format!("{{\"not\":{not}}}");
        assert!(!parse(&not_not).evaluate(&ctx));
    }

    // -- determinism and canonical form ---------------------------------------

    #[test]
    fn evaluation_is_deterministic() {
        let ctx = ctx();
        let json = format!(
            "{{\"all\":[{},{{\"any\":[{},{}]}}]}}",
            leaf("task.status", "todo"),
            leaf("task.priority", "high"),
            leaf("task.assignee_id", "00000000-0000-0000-0000-00000000000a"),
        );
        let c = parse(&json);
        assert_eq!(c.evaluate(&ctx), c.evaluate(&ctx));
    }

    #[test]
    fn canonical_serialization_round_trips() {
        let json = format!(
            "{{\"all\":[ {{\"any\":[{},{}] }}, {{\"not\":{}}}, {} ]}}",
            leaf("task.status", "todo"),
            leaf("task.priority", "low"),
            leaf("task.reporter_id", "00000000-0000-0000-0000-00000000000c"),
            "{\"field\":\"task.status\",\"op\":\"IN\",\"values\":[\"todo\",\"in_progress\"]}",
        );
        let c = parse(&json);
        let canonical = c.to_json_str();
        let reparsed = Condition::from_json_str(&canonical).expect("canonical reparses");
        assert_eq!(c, reparsed);
        // Canonical form is compact: strictly shorter than the spaced input.
        assert!(canonical.chars().count() < json.chars().count());
    }
    /// Single-source proof (Increment 19): the traced path and the plain
    /// boolean path agree for every battery condition/context pair, so the
    /// dry-run trace can never diverge from production evaluation.
    #[test]
    fn traced_evaluation_matches_plain_evaluation() {
        let conditions = vec![
            Condition::from_json_str(r#"{"field":"task.status","op":"EQ","value":"todo"}"#)
                .expect("valid"),
            Condition::from_json_str(
                r#"{"all":[{"field":"task.status","op":"IN","values":["todo","in_progress"]},{"not":{"field":"task.priority","op":"EQ","value":"low"}}]}"#,
            )
            .expect("valid"),
            Condition::from_json_str(
                r#"{"any":[{"field":"task.assignee_id","op":"EQ","value":null},{"field":"event.new_status","op":"EQ","value":"in_review"}]}"#,
            )
            .expect("valid"),
            Condition::from_json_str(
                r#"{"not":{"any":[{"field":"task.reporter_id","op":"EQ","value":null},{"all":[{"field":"task.priority","op":"NEQ","value":"urgent"},{"field":"task.status","op":"NOT_IN","values":["closed"]}]}]}}"#,
            )
            .expect("valid"),
        ];
        for condition in &conditions {
            let (result, trace) = condition.evaluate_traced(&ctx());
            assert_eq!(result, condition.evaluate(&ctx()));
            assert_eq!(trace_result(&trace), result, "trace root must agree");
        }
        // Integration namespace conditions evaluate identically through the
        // traced path (the dry-run surface).
        let integration_condition = Condition::from_json_str_for(
            r#"{"all":[{"field":"integration.branch","op":"EQ","value":"main"},{"field":"integration.commit_count","op":"NEQ","value":null}]}"#,
            crate::rules::events::TriggerNamespace::Integration,
        )
        .expect("valid integration condition");
        let owned = IntegrationEvalOwned {
            provider: "github".into(),
            event_type: "git_push".into(),
            branch: Some("main".into()),
            repository: Some("octocat/tasker".into()),
            actor: Some("octocat".into()),
            commit_count: Some("3".into()),
        };
        let base = ctx();
        let ictx = EvalContext {
            integration: Some(owned.borrow()),
            ..base
        };
        let (result, trace) = integration_condition.evaluate_traced(&ictx);
        assert_eq!(result, integration_condition.evaluate(&ictx));
        assert!(result);
        assert!(trace_result(&trace));
    }

    fn trace_result(trace: &EvalTrace) -> bool {
        match trace {
            EvalTrace::All { result, .. }
            | EvalTrace::Any { result, .. }
            | EvalTrace::Not { result, .. }
            | EvalTrace::Compare { result, .. } => *result,
        }
    }
}

#[cfg(test)]
mod namespace_tests {
    use super::*;
    use crate::rules::events::TriggerNamespace;

    #[test]
    fn integration_conditions_validate_with_integration_namespace() {
        let json = r#"{"field":"integration.provider","op":"EQ","value":"github"}"#;
        let c = Condition::from_json_str_for(json, TriggerNamespace::Integration)
            .expect("integration condition valid");
        assert!(c.to_json_str().contains("integration.provider"));
    }

    #[test]
    fn task_fields_rejected_on_integration_triggers() {
        let json = r#"{"field":"task.status","op":"EQ","value":"todo"}"#;
        let err = Condition::from_json_str_for(json, TriggerNamespace::Integration)
            .expect_err("task field on integration trigger");
        assert!(err.0[0].message.contains("namespace"), "{err}");
    }

    #[test]
    fn integration_fields_rejected_on_task_triggers() {
        // The default from_json_str is task-scoped.
        let json = r#"{"field":"integration.provider","op":"EQ","value":"github"}"#;
        let err = Condition::from_json_str(json).expect_err("integration field on task trigger");
        assert!(err.0[0].message.contains("namespace"), "{err}");
    }

    #[test]
    fn integration_text_values_bounded() {
        let long = "a".repeat(256);
        let json = format!(r#"{{"field":"integration.branch","op":"EQ","value":"{long}"}}"#);
        assert!(
            Condition::from_json_str_for(&json, TriggerNamespace::Integration).is_err(),
            "text operand over 255 chars rejected"
        );
        let exact = "a".repeat(255);
        let json = format!(r#"{{"field":"integration.branch","op":"EQ","value":"{exact}"}}"#);
        assert!(
            Condition::from_json_str_for(&json, TriggerNamespace::Integration).is_ok(),
            "255-char operand accepted"
        );
    }

    #[test]
    fn integration_in_lists_use_text_operands() {
        let json = r#"{"field":"integration.repository","op":"IN",
                       "values":["octocat/hello-world","group/project"]}"#;
        let c = Condition::from_json_str_for(json, TriggerNamespace::Integration)
            .expect("valid IN list");
        assert!(c.to_json_str().contains("octocat/hello-world"));
    }

    // ---- Evaluation with the taskless integration context (Task 5) ----

    fn integration_ctx() -> EvalContext<'static> {
        EvalContext {
            task_status: "",
            task_priority: "",
            task_assignee_id: None,
            task_reporter_id: None,
            event_actor_id: None, // external actors never become Tasker users
            event_previous_status: None,
            event_new_status: None,
            event_previous_priority: None,
            event_new_priority: None,
            event_trigger: super::super::TriggerType::TaskStatusChanged, // unused on this path
            event_origin: super::super::EventOrigin::Integration,
            event_causing_execution_id: None,
            schedule: None,
            integration: Some(IntegrationEvalContext {
                provider: "github",
                event_type: "push",
                branch: Some("feature/login"),
                repository: Some("octocat/tasker"),
                actor: Some("octocat"),
                commit_count: Some("3"),
            }),
        }
    }

    #[test]
    fn integration_fields_evaluate_from_the_snapshot_context() {
        let provider = Condition::from_json_str_for(
            r#"{"field":"integration.provider","op":"EQ","value":"github"}"#,
            TriggerNamespace::Integration,
        )
        .expect("condition");
        assert!(provider.evaluate(&integration_ctx()));
        let branch = Condition::from_json_str_for(
            r#"{"field":"integration.branch","op":"EQ","value":"feature/login"}"#,
            TriggerNamespace::Integration,
        )
        .expect("condition");
        assert!(branch.evaluate(&integration_ctx()));
        let branch_other = Condition::from_json_str_for(
            r#"{"field":"integration.branch","op":"EQ","value":"other"}"#,
            TriggerNamespace::Integration,
        )
        .expect("condition");
        assert!(!branch_other.evaluate(&integration_ctx()));
        let commits = Condition::from_json_str_for(
            r#"{"field":"integration.commit_count","op":"EQ","value":"3"}"#,
            TriggerNamespace::Integration,
        )
        .expect("condition");
        assert!(commits.evaluate(&integration_ctx()));
        let repo_in = Condition::from_json_str_for(
            r#"{"field":"integration.repository","op":"IN",
                "values":["octocat/tasker","group/other"]}"#,
            TriggerNamespace::Integration,
        )
        .expect("condition");
        assert!(repo_in.evaluate(&integration_ctx()));
    }

    #[test]
    fn missing_integration_values_evaluate_to_none() {
        // A field absent from the snapshot (e.g. a release event has no
        // branch) evaluates to missing: EQ against any value is false.
        let json = r#"{"field":"integration.branch","op":"EQ","value":"feature/login"}"#;
        let c = Condition::from_json_str_for(json, TriggerNamespace::Integration).expect("c");
        let mut ctx = integration_ctx();
        ctx.integration = Some(IntegrationEvalContext {
            provider: "github",
            event_type: "release",
            branch: None,
            repository: None,
            actor: Some("releaser"),
            commit_count: None,
        });
        assert!(!c.evaluate(&ctx));
    }

    #[test]
    fn integration_fields_are_missing_without_a_task_context() {
        // On the task path (integration: None) integration conditions
        // evaluate to missing — defensive; namespace validation keeps such
        // rules from existing.
        let json = r#"{"field":"integration.provider","op":"EQ","value":"github"}"#;
        let c = Condition::from_json_str_for(json, TriggerNamespace::Integration).expect("c");
        let task_ctx = EvalContext {
            task_status: "todo",
            task_priority: "high",
            task_assignee_id: None,
            task_reporter_id: None,
            event_actor_id: None,
            event_previous_status: None,
            event_new_status: None,
            event_previous_priority: None,
            event_new_priority: None,
            event_trigger: super::super::TriggerType::TaskStatusChanged,
            event_origin: super::super::EventOrigin::User,
            event_causing_execution_id: None,
            integration: None,
            schedule: None,
        };
        assert!(!c.evaluate(&task_ctx));
    }
}
