//! Recurrence computation for the durable scheduler (Increment 20).
//!
//! Pure, unit-tested, timezone-aware. All instants are epoch milliseconds
//! UTC; wall-clock kinds (`daily`/`weekly`/`monthly`) resolve in the
//! schedule's IANA timezone and therefore observe daylight-saving
//! transitions.
//!
//! Semantics (documented in ADR-0027):
//! - **DST gap** (a local time that does not exist, e.g. 02:30 on a
//!   spring-forward date): the day's occurrence is SKIPPED — the next
//!   occurrence is the same wall clock on the following day. This is the
//!   honest, fragile-free policy (shifting a nonexistent instant by an
//!   offset cannot produce a wall clock that ever existed).
//! - **DST overlap** (a local time that happens twice on a fall-back date):
//!   resolves to the EARLIER of the two instants (first occurrence).
//! - **Month-end clamp**: a monthly recurrence on day 31 fires on the last
//!   day of shorter months (30/28/29).
//! - **Interval** recurrence is pure duration arithmetic (no calendar or
//!   DST semantics) — documented as such.
//! - Cron expressions are deliberately NOT supported (no cron dependency;
//!   the structured kinds cover the product needs; the API documents the
//!   limitation honestly).
//!
//! Weekdays are ISO numbers: 1=Monday … 7=Sunday.

use serde::Deserialize;
use time::OffsetDateTime;
use time_tz::{Offset, OffsetDateTimeExt, OffsetResult, PrimitiveDateTimeExt, TimeZone};

const DAY_MS: i64 = 86_400_000;
const TIME_MAX_CHARS: usize = 5;

/// A validated recurrence definition. Constructed only through
/// [`parse_definition`]; the canonical JSON is stored on the schedule row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recurrence {
    pub kind: RecurrenceKind,
    /// Wall-clock time of day for calendar kinds: (hour, minute), UTC-naive.
    pub time_of_day: Option<(u8, u8)>,
    /// ISO weekdays (1=Mon..7=Sun) for the weekly kind.
    pub weekdays: Option<Vec<u8>>,
    /// Day of month (1..=31, clamped) for the monthly kind.
    pub day_of_month: Option<u8>,
    /// Absolute instant (epoch ms) for the once kind.
    pub at_utc: Option<i64>,
    /// Interval period (ms) for the interval kind.
    pub every_ms: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecurrenceKind {
    Once,
    Daily,
    Weekly,
    Monthly,
    Interval,
}

/// Strict raw shapes (deny_unknown_fields; each kind's keys are its
/// discriminators, mirroring the action DSL grammar).
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct OnceRaw {
    at: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DailyRaw {
    time: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct WeeklyRaw {
    time: String,
    weekdays: Vec<u8>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct MonthlyRaw {
    time: String,
    day_of_month: u8,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct IntervalRaw {
    every_minutes: i64,
    start_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum RecurrenceRaw {
    Once(OnceRaw),
    Daily(DailyRaw),
    Weekly(WeeklyRaw),
    Monthly(MonthlyRaw),
    Interval(IntervalRaw),
}

/// Parse `HH:MM` (00:00..=23:59, zero-padded).
fn parse_time(raw: &str) -> Result<(u8, u8), String> {
    if raw.chars().count() != TIME_MAX_CHARS || raw.as_bytes().get(2) != Some(&b':') {
        return Err(format!("`time` must be HH:MM, got `{raw}`"));
    }
    let (h, m) = raw.split_once(':').ok_or("invalid time")?;
    let hour: u8 = h.parse().map_err(|_| format!("invalid hour in `{raw}`"))?;
    let minute: u8 = m.parse().map_err(|_| format!("invalid minute in `{raw}`"))?;
    if hour > 23 || minute > 59 {
        return Err(format!("time `{raw}` out of range"));
    }
    Ok((hour, minute))
}

/// Parse an RFC 3339 instant to epoch ms (offsets are honored; the result
/// is canonical UTC).
fn parse_rfc3339_ms(raw: &str) -> Result<i64, String> {
    OffsetDateTime::parse(raw, &time::format_description::well_known::Rfc3339)
        .map(|dt| dt.unix_timestamp() * 1000 + i64::from(dt.millisecond()))
        .map_err(|e| format!("invalid RFC 3339 instant `{raw}`: {e}"))
}

impl Recurrence {
    /// Parse and validate a serialized definition (strict; every unknown
    /// key, malformed time, out-of-range weekday/day, or bad instant is an
    /// error — never a silent default).
    ///
    /// # Errors
    /// A human-readable validation message.
    pub fn parse_definition(json: &str) -> Result<Self, String> {
        let raw: RecurrenceRaw = serde_json::from_str(json)
            .map_err(|e| format!("invalid recurrence definition: {e}"))?;
        match raw {
            RecurrenceRaw::Once(r) => Ok(Self {
                kind: RecurrenceKind::Once,
                time_of_day: None,
                weekdays: None,
                day_of_month: None,
                at_utc: Some(parse_rfc3339_ms(&r.at)?),
                every_ms: None,
            }),
            RecurrenceRaw::Daily(r) => Ok(Self {
                kind: RecurrenceKind::Daily,
                time_of_day: Some(parse_time(&r.time)?),
                weekdays: None,
                day_of_month: None,
                at_utc: None,
                every_ms: None,
            }),
            RecurrenceRaw::Weekly(r) => {
                let mut weekdays = r.weekdays.clone();
                weekdays.sort_unstable();
                weekdays.dedup();
                if weekdays.is_empty() || weekdays.iter().any(|d| !(1..=7).contains(d)) {
                    return Err("`weekdays` must be a non-empty list of ISO weekdays 1-7".into());
                }
                Ok(Self {
                    kind: RecurrenceKind::Weekly,
                    time_of_day: Some(parse_time(&r.time)?),
                    weekdays: Some(weekdays),
                    day_of_month: None,
                    at_utc: None,
                    every_ms: None,
                })
            }
            RecurrenceRaw::Monthly(r) => {
                if !(1..=31).contains(&r.day_of_month) {
                    return Err("`day_of_month` must be 1-31".into());
                }
                Ok(Self {
                    kind: RecurrenceKind::Monthly,
                    time_of_day: Some(parse_time(&r.time)?),
                    weekdays: None,
                    day_of_month: Some(r.day_of_month),
                    at_utc: None,
                    every_ms: None,
                })
            }
            RecurrenceRaw::Interval(r) => {
                if !(1..=10080).contains(&r.every_minutes) {
                    return Err("`every_minutes` must be 1-10080 (7 days)".into());
                }
                let at_utc = match &r.start_at {
                    Some(at) => Some(parse_rfc3339_ms(at)?),
                    None => None,
                };
                Ok(Self {
                    kind: RecurrenceKind::Interval,
                    time_of_day: None,
                    weekdays: None,
                    day_of_month: None,
                    at_utc,
                    every_ms: Some(r.every_minutes * 60_000),
                })
            }
        }
    }

    /// Canonical JSON for storage.
    #[must_use]
    pub fn to_json_value(&self) -> serde_json::Value {
        use serde_json::json;
        match self.kind {
            RecurrenceKind::Once => json!({"at": rfc3339(self.at_utc.unwrap_or_default())}),
            RecurrenceKind::Daily => json!({"time": time_str(self.time_of_day)}),
            RecurrenceKind::Weekly => json!({
                "time": time_str(self.time_of_day),
                "weekdays": self.weekdays.clone().unwrap_or_default(),
            }),
            RecurrenceKind::Monthly => json!({
                "time": time_str(self.time_of_day),
                "day_of_month": self.day_of_month.unwrap_or(1),
            }),
            RecurrenceKind::Interval => {
                let base = json!({
                    "every_minutes": self.every_ms.unwrap_or(60_000) / 60_000,
                });
                match self.at_utc {
                    Some(at) => {
                        let mut map = base.as_object().expect("object").clone();
                        map.insert("start_at".into(), json!(rfc3339(at)));
                        serde_json::Value::Object(map)
                    }
                    None => base,
                }
            }
        }
    }

    /// The first occurrence strictly after `after_ms`, resolved in `tz`.
    /// `None` when the recurrence is exhausted (`once` already fired).
    #[must_use]
    pub fn next_after(&self, tz: &time_tz::Tz, after_ms: i64) -> Option<i64> {
        match self.kind {
            RecurrenceKind::Once => {
                let at = self.at_utc?;
                (at > after_ms).then_some(at)
            }
            RecurrenceKind::Interval => {
                // Pure duration arithmetic; the anchor (explicit start_at or
                // the schedule's creation) defines the grid.
                let every = self.every_ms?;
                let anchor = self.at_utc.unwrap_or(after_ms);
                if anchor > after_ms {
                    return Some(anchor);
                }
                let steps = (after_ms - anchor) / every + 1;
                Some(anchor + steps * every)
            }
            RecurrenceKind::Daily => {
                let (hour, minute) = self.time_of_day?;
                let mut local_date = to_local_date(tz, after_ms);
                loop {
                    // Nonexistent wall clocks (spring-forward gaps) skip the
                    // day: the next occurrence is the same clock tomorrow.
                    if let Some(candidate) = resolve_local(tz, local_date, hour, minute) {
                        if candidate > after_ms {
                            return Some(candidate);
                        }
                    }
                    local_date = local_date.next_day().expect("date arithmetic overflow");
                }
            }
            RecurrenceKind::Weekly => {
                let (hour, minute) = self.time_of_day?;
                let weekdays = self.weekdays.as_ref()?;
                let mut local_date = to_local_date(tz, after_ms);
                loop {
                    let weekday = weekday_of(local_date);
                    if weekdays.contains(&weekday) {
                        if let Some(candidate) = resolve_local(tz, local_date, hour, minute) {
                            if candidate > after_ms {
                                return Some(candidate);
                            }
                        }
                    }
                    local_date = local_date.next_day().expect("date arithmetic overflow");
                }
            }
            RecurrenceKind::Monthly => {
                let (hour, minute) = self.time_of_day?;
                let wanted = self.day_of_month?;
                let mut local_date = to_local_date(tz, after_ms);
                loop {
                    let (year, month, _) = local_date.to_calendar_date();
                    let day = wanted.min(days_in_month(year, u8::from(month)));
                    let candidate_date = time::Date::from_calendar_date(year, month, day)
                        .expect("clamped day is always valid");
                    if let Some(candidate) = resolve_local(tz, candidate_date, hour, minute) {
                        if candidate > after_ms {
                            return Some(candidate);
                        }
                    }
                    // Advance to the first day of the next month.
                    let (ny, nm) = if month == time::Month::December {
                        (year + 1, time::Month::January)
                    } else {
                        (year, month.next())
                    };
                    local_date = time::Date::from_calendar_date(ny, nm, 1)
                        .expect("first of month is always valid");
                }
            }
        }
    }
}

fn time_str(time_of_day: Option<(u8, u8)>) -> String {
    match time_of_day {
        Some((h, m)) => format!("{h:02}:{m:02}"),
        None => "00:00".into(),
    }
}

fn rfc3339(epoch_ms: i64) -> String {
    match OffsetDateTime::from_unix_timestamp(epoch_ms / 1000) {
        Ok(dt) => dt
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default(),
        Err(_) => String::new(),
    }
}

/// The local (tz) calendar date the instant falls on.
fn to_local_date(tz: &time_tz::Tz, epoch_ms: i64) -> time::Date {
    let utc = OffsetDateTime::from_unix_timestamp(epoch_ms.div_euclid(1000))
        .expect("epoch seconds are representable");
    let local = utc.to_timezone(tz);
    local.date()
}

fn weekday_of(date: time::Date) -> u8 {
    match date.weekday() {
        time::Weekday::Monday => 1,
        time::Weekday::Tuesday => 2,
        time::Weekday::Wednesday => 3,
        time::Weekday::Thursday => 4,
        time::Weekday::Friday => 5,
        time::Weekday::Saturday => 6,
        time::Weekday::Sunday => 7,
    }
}

fn days_in_month(year: i32, month: u8) -> u8 {
    let month = time::Month::try_from(month).expect("1-12 is a valid month");
    time::Date::from_calendar_date(year, month, 1)
        .expect("first of month is valid")
        .month()
        .length(year)
}

/// Resolve a local wall-clock time to a UTC instant. `None` marks a
/// nonexistent wall clock (spring-forward gap) — callers skip to the next
/// day per the documented policy. Ambiguous (fall-back overlap) instants
/// resolve to the EARLIER of the two candidates.
fn resolve_local(
    tz: &time_tz::Tz,
    date: time::Date,
    hour: u8,
    minute: u8,
) -> Option<i64> {
    let naive = time::PrimitiveDateTime::new(
        date,
        time::Time::from_hms(hour, minute, 0).expect("validated HH:MM"),
    );
    match naive.assume_timezone(tz) {
        OffsetResult::Some(dt) => Some(dt.unix_timestamp() * 1000),
        OffsetResult::Ambiguous(first, _) => Some(first.unix_timestamp() * 1000),
        OffsetResult::None => None,
    }
}
