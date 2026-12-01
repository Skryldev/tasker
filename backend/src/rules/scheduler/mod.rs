//! Durable scheduler worker (Increment 20).
//!
//! Materializes and fires due schedule occurrences inside the EXISTING
//! execution pipeline: each firing creates a `schedule_triggered` domain
//! event (`origin='automation'`, taskless), a rule execution pinned to the
//! exact rule version, and the standard outbox intents — so retries, DLQ,
//! the ledger, and history all behave identically to the other execution
//! sources. The worker never executes actions directly.
//!
//! Concurrency: the same guarded-claim / fenced-update pattern as the
//! outbox dispatcher. A claimed schedule carries a lease; every cursor
//! update is predicated on the claim token; a lost claim rolls the whole
//! firing transaction back. Occurrence identity `UNIQUE(schedule_id,
//! scheduled_at)` makes duplicate materialization impossible even if a
//! crash replays a claim.
//!
//! Catch-up policy (ADR-0027): occurrences whose scheduled time fell
//! outside the configured catch-up window are recorded as `skipped`
//! (reason `missed_window`) — never silently dropped, never replayed
//! unbounded. Per-cycle work is bounded (`max_occurrences_per_cycle`).

pub mod api;
pub mod recurrence;

use sqlx::Row;

use crate::config::RulesWorkerConfig;
use crate::db::{Args, Conn, Database};
use crate::error::AppError;
use crate::http::metrics::{Metrics, SchedulerEvent};

use super::conditions::{Condition, ScheduleEvalContext};
use super::engine::{idempotency_key, planned_actions_json};
use super::events::{DomainEvent, EventOrigin, TriggerType};
use super::{ActionDef, RuleError};

/// One poll cycle: lease recovery → claim due schedules → fire occurrences.
/// Returns the number of schedules processed (fired or advanced).
pub async fn run_once(
    db: &Database,
    config: &RulesWorkerConfig,
    worker_id: &str,
    metrics: &Metrics,
) -> Result<usize, AppError> {
    let now = crate::util::now_ms();
    let recovered = recover_expired_leases(db, now).await?;
    if recovered > 0 {
        metrics.observe_scheduler(SchedulerEvent::LeaseRecovered(recovered));
    }

    let due = claim_due_schedules(db, config, worker_id, now).await?;
    let mut processed = 0usize;
    for (schedule_id, claim_token) in due {
        match process_schedule(db, config, &schedule_id, &claim_token, now, metrics).await {
            Ok(true) => processed += 1,
            Ok(false) => {
                // Stale claim (lease reaped concurrently): nothing to do.
                metrics.observe_scheduler(SchedulerEvent::StaleRejected);
            }
            Err(err) => {
                tracing::warn!(
                    worker_id = %worker_id,
                    schedule_id = %schedule_id,
                    error = %err,
                    "schedule processing failed; lease will expire"
                );
            }
        }
    }
    Ok(processed)
}

/// Schedules claimed for processing whose lease expired return to claimable
/// state. Attempt budgets do not exist here — a crash between claim and
/// fire loses nothing (the occurrence identity guards duplication).
async fn recover_expired_leases(db: &Database, now: i64) -> Result<u64, AppError> {
    let mut conn = db.conn();
    // Two placeholders (updated_at SET + the expiry predicate) require two
    // binds: a missing bind is a malformed packet on MySQL's binary protocol.
    let mut args = Args::new();
    args.i(now).i(now);
    let affected = conn
        .execute(
            "UPDATE automation_schedules SET claim_token = NULL, worker_id = NULL, \
             claimed_at = NULL, lease_expires_at = NULL, updated_at = ? \
             WHERE lease_expires_at IS NOT NULL AND lease_expires_at < ?",
            args,
        )
        .await?;
    Ok(affected)
}

/// Claim up to `batch_size` due schedules with a guarded per-row UPDATE —
/// the winner set is exact and portable across engines.
async fn claim_due_schedules(
    db: &Database,
    config: &RulesWorkerConfig,
    worker_id: &str,
    now: i64,
) -> Result<Vec<(String, String)>, AppError> {
    let mut conn = db.conn();
    let mut args = Args::new();
    args.i(now).i(i64::from(config.batch_size.min(100)));
    let rows = conn
        .fetch_all(
            "SELECT id FROM automation_schedules WHERE state = 'active' \
             AND next_due_at IS NOT NULL AND next_due_at <= ? \
             ORDER BY next_due_at, id LIMIT ?",
            args,
        )
        .await?;
    let mut claimed = Vec::with_capacity(rows.len());
    for row in &rows {
        let schedule_id: String = row.try_get("id")?;
        let token = crate::security::token::generate();
        let lease_end = now + i64::try_from(config.scheduler.lease_ms).unwrap_or(i64::MAX);
        let mut args = Args::new();
        args.s(&token)
            .s(worker_id)
            .i(now)
            .i(lease_end)
            .i(now)
            .s(&schedule_id)
            .i(now);
        let affected = conn
            .execute(
                "UPDATE automation_schedules SET claim_token = ?, worker_id = ?, \
                 claimed_at = ?, lease_expires_at = ?, updated_at = ? \
                 WHERE id = ? AND state = 'active' AND next_due_at IS NOT NULL \
                 AND next_due_at <= ? AND claim_token IS NULL",
                args,
            )
            .await?;
        if affected == 1 {
            claimed.push((schedule_id, token));
        }
    }
    Ok(claimed)
}

/// Fire (or catch-up-skip) the due occurrences of one claimed schedule,
/// atomically advancing the cursor and releasing the claim. Returns `false`
/// when the claim was lost to another worker (fencing rejection).
async fn process_schedule(
    db: &Database,
    config: &RulesWorkerConfig,
    schedule_id: &str,
    claim_token: &str,
    now: i64,
    metrics: &Metrics,
) -> Result<bool, AppError> {
    let mut conn = db.begin().await?;

    let mut args = Args::new();
    args.s(schedule_id).s(claim_token);
    let schedule = conn
        .fetch_optional(
            "SELECT s.rule_id, s.team_id, s.definition, s.timezone, s.next_due_at, s.state, \
                    r.current_version, CASE WHEN r.enabled THEN 1 ELSE 0 END AS enabled, \
                    r.archived_at, r.condition_json, r.actions_json \
             FROM automation_schedules s \
             JOIN rules r ON r.id = s.rule_id \
             WHERE s.id = ? AND s.claim_token = ? AND s.lease_expires_at IS NOT NULL",
            args,
        )
        .await?
        .ok_or(AppError::NotFound("claimed schedule not found"))?;

    if schedule.try_get::<i64, _>("enabled")? == 0 {
        // A disabled rule pauses firing: release the claim without firing.
        let mut args = Args::new();
        args.i(now).s(schedule_id).s(claim_token);
        conn.execute(
            "UPDATE automation_schedules SET claim_token = NULL, worker_id = NULL, \
             claimed_at = NULL, lease_expires_at = NULL, updated_at = ? \
             WHERE id = ? AND claim_token = ?",
            args,
        )
        .await?;
        conn.commit().await?;
        return Ok(true);
    }

    let recurrence =
        recurrence::Recurrence::parse_definition(&schedule.try_get::<String, _>("definition")?)
            .map_err(|message| {
                AppError::internal(format!("stored schedule definition invalid: {message}"))
            })?;
    let tz = recurrence_timezone(&schedule.try_get::<String, _>("timezone")?)?;
    let team_id: String = schedule.try_get("team_id")?;
    let rule_id: String = schedule.try_get("rule_id")?;
    let condition_json: String = schedule.try_get("condition_json")?;
    let actions_json: String = schedule.try_get("actions_json")?;
    let current_version: i64 = schedule.try_get("current_version")?;

    // Validate the stored definition: corruption fails loudly (whole firing
    // rolls back), mirroring the engine's stored-definition policy.
    let condition =
        Condition::from_json_str_for(&condition_json, super::events::TriggerNamespace::Schedule)
            .map_err(|RuleError(errors)| {
                AppError::internal(
                    errors
                        .iter()
                        .map(|e| format!("{}: {}", e.field, e.message))
                        .collect::<Vec<_>>()
                        .join("; "),
                )
            })?;
    let actions = ActionDef::list_from_json_str(&actions_json).map_err(|err| {
        AppError::internal(format!("stored schedule actions failed validation: {err}"))
    })?;

    let catchup_start = now - i64::try_from(config.scheduler.catchup_window_ms).unwrap_or(i64::MAX);
    let mut cursor = schedule
        .try_get::<Option<i64>, _>("next_due_at")?
        .ok_or_else(|| AppError::internal("claimed schedule has no next_due_at"))?;
    let mut fired = 0usize;
    let mut skipped = 0usize;

    for _ in 0..config.scheduler.max_occurrences_per_cycle {
        if cursor > now {
            break;
        }
        if cursor < catchup_start {
            // Outside the catch-up window: record the skip (immutable,
            // honest accounting) and advance. The identity constraint makes
            // a concurrent duplicate insert a no-op.
            let mut args = Args::new();
            args.s(crate::util::new_id())
                .s(schedule_id)
                .s(&team_id)
                .s(&rule_id)
                .i(current_version)
                .i(cursor)
                .s("missed_window")
                .i(now);
            conn.execute(
                "INSERT INTO automation_schedule_occurrences \
                 (id, schedule_id, team_id, rule_id, rule_version, scheduled_at, \
                  state, skip_reason, materialized_at, fired_at) \
                 VALUES (?, ?, ?, ?, ?, ?, 'skipped', ?, ?, NULL)",
                args,
            )
            .await
            .or_else(|err| {
                if format!("{err}").contains("UNIQUE")
                    || format!("{err}").contains("Duplicate entry")
                    || format!("{err}").contains("duplicate key")
                {
                    Ok(0)
                } else {
                    Err(err)
                }
            })?;
            skipped += 1;
        } else {
            // Within the window: fire through the standard pipeline.
            fire_occurrence(
                &mut conn,
                schedule_id,
                &team_id,
                &rule_id,
                current_version,
                cursor,
                &condition,
                &actions,
                &planned_actions_json(&actions),
                now,
            )
            .await?;
            fired += 1;
        }
        if let Some(next) = recurrence.next_after(tz, cursor) {
            cursor = next;
        } else {
            // Recurrence exhausted: the schedule completes.
            cursor = 0;
            break;
        }
    }
    metrics.observe_scheduler(SchedulerEvent::Fired(fired as u64));
    if skipped > 0 {
        metrics.observe_scheduler(SchedulerEvent::Skipped(skipped as u64));
    }

    // Terminal or continuing cursor + fenced claim release.
    let exhausted = recurrence.kind == recurrence::RecurrenceKind::Once || cursor == 0;
    let mut args = Args::new();
    if exhausted {
        args.s("completed").opt_i(None::<i64>);
    } else {
        args.s("active").i(cursor);
    }
    args.i(now).i(now).s(schedule_id).s(claim_token);
    let affected = conn
        .execute(
            "UPDATE automation_schedules SET state = ?, next_due_at = ?, last_fired_at = ?, \
             updated_at = ?, claim_token = NULL, worker_id = NULL, claimed_at = NULL, \
             lease_expires_at = NULL \
             WHERE id = ? AND claim_token = ?",
            args,
        )
        .await?;
    if affected == 0 {
        return Err(AppError::Conflict(
            "schedule claim is no longer owned by this worker".into(),
        ));
    }
    conn.commit().await?;
    Ok(true)
}

#[allow(clippy::too_many_arguments)]
async fn fire_occurrence(
    conn: &mut Conn<'_>,
    schedule_id: &str,
    team_id: &str,
    rule_id: &str,
    rule_version: i64,
    scheduled_at: i64,
    condition: &Condition,
    actions: &[ActionDef],
    planned_summary: &str,
    now: i64,
) -> Result<(), AppError> {
    // Occurrence identity: the UNIQUE(schedule_id, scheduled_at) constraint
    // converges duplicate claims/crash replays to a no-op.
    let mut args = Args::new();
    args.s(crate::util::new_id())
        .s(schedule_id)
        .s(team_id)
        .s(rule_id)
        .i(rule_version)
        .i(scheduled_at)
        .i(now);
    let inserted = conn
        .execute(
            "INSERT INTO automation_schedule_occurrences \
             (id, schedule_id, team_id, rule_id, rule_version, scheduled_at, \
              state, skip_reason, materialized_at, fired_at) \
             VALUES (?, ?, ?, ?, ?, ?, 'fired', NULL, ?, NULL)",
            args,
        )
        .await
        .or_else(|err| {
            if format!("{err}").contains("UNIQUE")
                || format!("{err}").contains("Duplicate entry")
                || format!("{err}").contains("duplicate key")
            {
                Ok(0)
            } else {
                Err(err)
            }
        })?;
    if inserted == 0 {
        // Already fired by a prior claim of the same occurrence.
        return Ok(());
    }

    // Domain event (taskless, automation origin). The provenance CHECK
    // requires NULL integration fields — satisfied by construction.
    let event_id = crate::util::new_id();
    let occurrence_iso = occurrence_iso(scheduled_at);
    let new_state = serde_json::json!({
        "schedule_id": schedule_id,
        "scheduled_at": scheduled_at,
    })
    .to_string();
    let mut args = Args::new();
    args.s(&event_id)
        .s("schedule_triggered")
        .i(i64::from(DomainEvent::SCHEMA_VERSION))
        .s(team_id)
        .opt_s(None::<String>) // actor_id: automation events have no user actor
        .opt_s(None::<String>) // previous_state: a schedule firing has none
        .s(&new_state)
        .s("automation")
        .i(now);
    conn.execute(
        "INSERT INTO domain_events (id, event_type, schema_version, team_id, task_id, \
         actor_id, previous_state, new_state, origin, causing_execution_id, occurred_at) \
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?)",
        args,
    )
    .await?;

    // Evaluate the schedule-namespace condition against the occurrence.
    let schedule_ctx = ScheduleEvalContext {
        schedule_id,
        occurrence_at: &occurrence_iso,
        firing: "true",
    };
    let eval_ctx = super::conditions::EvalContext {
        task_status: "",
        task_priority: "",
        task_assignee_id: None,
        task_reporter_id: None,
        event_actor_id: None,
        event_previous_status: None,
        event_new_status: None,
        event_previous_priority: None,
        event_new_priority: None,
        event_trigger: TriggerType::TaskStatusChanged,
        event_origin: EventOrigin::Automation,
        event_causing_execution_id: None,
        integration: None,
        schedule: Some(schedule_ctx),
    };
    let matched = condition.evaluate(&eval_ctx);
    if !matched {
        // Honest record: the schedule fired, the condition declined.
        // Bind count MUST equal the placeholder count: trigger_type and
        // condition_result are SQL literals here ('schedule'/'not_matched'
        // in the VALUES list), so they take NO bind. Extra binds are
        // tolerated by the PostgreSQL/SQLite drivers but shift the MySQL
        // binary-protocol parameter layout and fail the statement.
        let mut args = Args::new();
        args.s(crate::util::new_id())
            .s(rule_id)
            .i(rule_version)
            .s(&event_id)
            .s(team_id)
            .opt_s(None::<String>)
            .i(now)
            .opt_i(None::<i64>);
        conn.execute(
            "INSERT INTO rule_executions (id, rule_id, rule_version, event_id, team_id, \
             task_id, trigger_type, condition_result, status, planned_actions, \
             error_category, error_detail, created_at, completed_at) \
             VALUES (?, ?, ?, ?, ?, NULL, 'schedule', 'not_matched', 'completed', ?, NULL, NULL, ?, ?)",
            args,
        )
        .await?;
        let mut args = Args::new();
        args.i(now).s(schedule_id).i(scheduled_at);
        conn.execute(
            "UPDATE automation_schedule_occurrences SET state = 'skipped', \
             skip_reason = 'condition_not_matched', fired_at = ? \
             WHERE schedule_id = ? AND scheduled_at = ? AND state = 'fired'",
            args,
        )
        .await?;
        return Ok(());
    }

    // Execution record (matched) pinned to the exact version.
    // Bind count MUST equal the placeholder count (trigger_type and
    // condition_result are SQL literals in the VALUES list — see above).
    let execution_id = crate::util::new_id();
    let mut args = Args::new();
    args.s(&execution_id)
        .s(rule_id)
        .i(rule_version)
        .s(&event_id)
        .s(team_id)
        .s(planned_summary)
        .i(now);
    conn.execute(
        "INSERT INTO rule_executions (id, rule_id, rule_version, event_id, team_id, \
         task_id, trigger_type, condition_result, status, planned_actions, \
         error_category, error_detail, created_at, completed_at) \
         VALUES (?, ?, ?, ?, ?, NULL, 'schedule', 'matched', 'planned', ?, NULL, NULL, ?, NULL)",
        args,
    )
    .await?;

    // Close the event↔execution audit cycle.
    let mut args = Args::new();
    args.s(&execution_id).s(&event_id);
    conn.execute(
        "UPDATE domain_events SET causing_execution_id = ? WHERE id = ?",
        args,
    )
    .await?;

    // Link the occurrence to its execution (the audit chain: occurrence →
    // execution → event) and stamp the fire time.
    let mut args = Args::new();
    args.i(now)
        .opt_s(Some(&execution_id))
        .s(schedule_id)
        .i(scheduled_at);
    conn.execute(
        "UPDATE automation_schedule_occurrences SET fired_at = ?, execution_id = ?          WHERE schedule_id = ? AND scheduled_at = ?",
        args,
    )
    .await?;

    // Outbox intents, same idempotency formula as every other source.
    for (index, action) in actions.iter().enumerate() {
        let payload = serde_json::to_string(&action.to_json_value())
            .expect("serializing a validated action cannot fail");
        let mut args = Args::new();
        args.s(crate::util::new_id())
            .s(&execution_id)
            .s(&event_id)
            .s(rule_id)
            .i(rule_version)
            .s(action_type_name(action))
            .i(i64::from(DomainEvent::SCHEMA_VERSION))
            .s(&payload)
            .s(idempotency_key(&event_id, rule_id, rule_version, index))
            .i(now)
            .i(now)
            .i(now);
        conn.execute(
            "INSERT INTO automation_outbox (id, execution_id, event_id, rule_id, \
             rule_version, task_id, action_type, schema_version, payload, \
             idempotency_key, status, attempts, next_attempt_at, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)",
            args,
        )
        .await?;
    }
    Ok(())
}

fn action_type_name(action: &ActionDef) -> &'static str {
    match action {
        ActionDef::AddComment { .. } => "add_comment",
        ActionDef::SendNotification { .. } => "send_notification",
        ActionDef::SendMessage { .. } => "send_message",
    }
}

fn occurrence_iso(epoch_ms: i64) -> String {
    time::OffsetDateTime::from_unix_timestamp(epoch_ms.div_euclid(1000))
        .map(|dt| {
            dt.format(&time::format_description::well_known::Rfc3339)
                .unwrap_or_default()
        })
        .unwrap_or_default()
}

pub(crate) fn recurrence_timezone(name: &str) -> Result<&'static time_tz::Tz, AppError> {
    time_tz::timezones::get_by_name(name)
        .ok_or_else(|| AppError::internal(format!("stored schedule timezone invalid: {name}")))
}

#[cfg(test)]
mod tests {
    use super::recurrence::{Recurrence, RecurrenceKind};
    use time_tz::timezones;

    fn parse(json: &str) -> Recurrence {
        Recurrence::parse_definition(json).expect("valid definition")
    }

    fn tz(name: &str) -> &'static time_tz::Tz {
        timezones::get_by_name(name).expect("valid timezone")
    }

    /// UTC epoch ms for an exact UTC instant (test helper).
    fn utc_ms(y: i32, m: u8, d: u8, h: u8, min: u8) -> i64 {
        time::Date::from_calendar_date(y, time::Month::try_from(m).unwrap(), d)
            .unwrap()
            .with_hms(h, min, 0)
            .unwrap()
            .assume_utc()
            .unix_timestamp()
            * 1000
    }

    #[test]
    fn once_fires_at_instant_then_exhausts() {
        let r = parse(r#"{"at": "2026-12-01T09:30:00Z"}"#);
        assert_eq!(r.kind, RecurrenceKind::Once);
        let at = utc_ms(2026, 12, 1, 9, 30);
        assert_eq!(r.next_after(tz("UTC"), at - 1), Some(at));
        assert_eq!(r.next_after(tz("UTC"), at), None);
    }

    #[test]
    fn daily_respects_wall_clock_in_utc() {
        let r = parse(r#"{"time": "09:30"}"#);
        let before = utc_ms(2026, 11, 20, 8, 0);
        assert_eq!(
            r.next_after(tz("UTC"), before),
            Some(utc_ms(2026, 11, 20, 9, 30))
        );
        let after = utc_ms(2026, 11, 20, 10, 0);
        assert_eq!(
            r.next_after(tz("UTC"), after),
            Some(utc_ms(2026, 11, 21, 9, 30))
        );
    }

    #[test]
    fn spring_forward_gap_skips_to_next_day() {
        // America/New_York 2026-03-08: 02:30 local does not exist (EST→EDT).
        // Policy: the day's occurrence is skipped — the next one is the
        // same wall clock on the following day (02:30 EDT, Mar 9).
        let r = parse(r#"{"time": "02:30"}"#);
        let before = utc_ms(2026, 3, 8, 5, 0); // 00:00 EST
        let next = r.next_after(tz("America/New_York"), before).expect("next");
        assert_eq!(
            next,
            utc_ms(2026, 3, 9, 6, 30),
            "02:30 Mar 8 skipped → 02:30 EDT Mar 9 = 07:30 UTC"
        );
    }

    #[test]
    fn fall_back_overlap_takes_earlier_instant() {
        // America/New_York 2026-11-01: 01:30 local happens twice (EDT then
        // EST). Policy: the earlier instant = 01:30 EDT = 05:30 UTC.
        let r = parse(r#"{"time": "01:30"}"#);
        let before = utc_ms(2026, 11, 1, 3, 0); // 23:00 EDT Oct 31
        let next = r.next_after(tz("America/New_York"), before).expect("next");
        assert_eq!(next, utc_ms(2026, 11, 1, 5, 30), "first 01:30 (EDT)");
    }

    #[test]
    fn monthly_clamps_to_month_end() {
        // Day 31 in a 30-day month: clamps to Nov 30.
        let r = parse(r#"{"time": "10:00", "day_of_month": 31}"#);
        let after = utc_ms(2026, 11, 1, 0, 0);
        assert_eq!(
            r.next_after(tz("UTC"), after),
            Some(utc_ms(2026, 11, 30, 10, 0))
        );
        // Next after that is Dec 31 (no clamp needed).
        let after2 = utc_ms(2026, 11, 30, 11, 0);
        assert_eq!(
            r.next_after(tz("UTC"), after2),
            Some(utc_ms(2026, 12, 31, 10, 0))
        );
    }

    #[test]
    fn weekly_selects_only_chosen_weekdays() {
        // 2026-11-20 is a Friday. Weekdays 1 and 5 (Mon, Fri).
        let r = parse(r#"{"time": "09:00", "weekdays": [1, 5]}"#);
        let after_friday = utc_ms(2026, 11, 20, 10, 0); // after Friday 09:00
        // Next: Monday 2026-11-23.
        assert_eq!(
            r.next_after(tz("UTC"), after_friday),
            Some(utc_ms(2026, 11, 23, 9, 0))
        );
    }

    #[test]
    fn interval_is_pure_duration_arithmetic() {
        let r = parse(r#"{"every_minutes": 90, "start_at": "2026-11-20T00:00:00Z"}"#);
        let after = utc_ms(2026, 11, 20, 1, 31);
        assert_eq!(
            r.next_after(tz("UTC"), after),
            Some(utc_ms(2026, 11, 20, 1, 30) + 3_600_000 + 1_800_000)
        );
    }

    #[test]
    fn invalid_definitions_are_rejected() {
        for json in [
            r#"{"kind": "cron", "expr": "* * * * *"}"#,
            r#"{"time": "9:30"}"#,
            r#"{"time": "25:00"}"#,
            r#"{"time": "09:00", "weekdays": [0]}"#,
            r#"{"time": "09:00", "weekdays": [8]}"#,
            r#"{"time": "09:00", "day_of_month": 0}"#,
            r#"{"time": "09:00", "day_of_month": 32}"#,
            r#"{"at": "not-a-date"}"#,
            r#"{"every_minutes": 0}"#,
            r#"{"every_minutes": 10081}"#,
            r#"{"unknown": true}"#,
        ] {
            assert!(
                Recurrence::parse_definition(json).is_err(),
                "must reject: {json}"
            );
        }
        assert!(Recurrence::parse_definition(r#"{"time": "09:00"}"#).is_ok());
    }

    #[test]
    fn unknown_timezone_names_are_rejected() {
        assert!(super::recurrence_timezone("Not/AZone").is_err());
        assert!(super::recurrence_timezone("Asia/Tehran").is_ok());
        assert!(super::recurrence_timezone("UTC").is_ok());
    }
}
