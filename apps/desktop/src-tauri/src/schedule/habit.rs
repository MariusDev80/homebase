//! Habits: types and pure functions (spec habits 4.2). No SQL, no clock: callers pass `now`.

use super::error::ScheduleError;
use crate::time::error::TimeError;
use crate::time::formats::format_local_date_time;
use crate::time::recurrence::{
    parse_weekday, weekday_name, Freq, RecurrenceRule, RuleEnd, Weekday,
};
use crate::time::zone::resolve_local;
use jiff::civil::{Date, DateTime, Time};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};

/// Weekdays in mask order: bit 0 is Monday, bit 6 is Sunday.
const WEEK: [Weekday; 7] = [
    Weekday::Mo,
    Weekday::Tu,
    Weekday::We,
    Weekday::Th,
    Weekday::Fr,
    Weekday::Sa,
    Weekday::Su,
];

/// Every day of the week.
pub const ALL_DAYS: u8 = 0b111_1111;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HabitSchedule {
    /// `mask`: bit 0 = Monday ... bit 6 = Sunday, `1..=127`.
    Days { mask: u8 },
    /// `target` times per ISO week, `1..=7`.
    Weekly { target: u8 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HabitRow {
    pub id: String,
    pub title: String,
    pub schedule: HabitSchedule,
    /// Wall-clock start date (`YYYY-MM-DD`).
    pub start_on: String,
    pub archived_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 1 to 7 distinct tokens `"MO"` to `"SU"` (the count is checked before any parsing) to a mask;
/// otherwise `InvalidInput { field }`.
pub fn mask_of(days: &[String], field: &str) -> Result<u8, ScheduleError> {
    if days.is_empty() || days.len() > WEEK.len() {
        return Err(ScheduleError::invalid(field));
    }
    let mut mask = 0u8;
    for token in days {
        let day = parse_weekday(token).ok_or_else(|| ScheduleError::invalid(field))?;
        let bit = WEEK
            .iter()
            .position(|d| *d == day)
            .ok_or_else(|| ScheduleError::invalid(field))?;
        let flag = 1u8 << bit;
        if mask & flag != 0 {
            return Err(ScheduleError::invalid(field));
        }
        mask |= flag;
    }
    Ok(mask)
}

/// The tokens of a mask, Monday first.
pub fn days_of(mask: u8) -> Vec<&'static str> {
    WEEK.iter()
        .enumerate()
        .filter(|(bit, _)| mask & (1u8 << bit) != 0)
        .map(|(_, day)| weekday_name(*day))
        .collect()
}

/// The recurrence rule of a habit reminder: 127 gives `FREQ=DAILY`, otherwise
/// `FREQ=WEEKLY;BYDAY=<days, Monday first>`. Precondition: `mask` in `1..=127` (guaranteed by
/// `mask_of`); an empty mask would give an invalid rule.
pub fn reminder_rule(mask: u8) -> String {
    debug_assert!(
        (1..=127).contains(&mask),
        "habit reminder mask out of bounds"
    );
    if mask & ALL_DAYS == ALL_DAYS {
        "FREQ=DAILY".to_owned()
    } else {
        format!("FREQ=WEEKLY;BYDAY={}", days_of(mask).join(","))
    }
}

/// The mask of a habit reminder rule; `None` outside the two forms (`DAILY`, or `WEEKLY` with
/// days; interval 1, no end, nothing else).
pub fn reminder_mask(rule: &RecurrenceRule) -> Option<u8> {
    if rule.interval != 1
        || rule.end != RuleEnd::Never
        || rule.by_nth_weekday.is_some()
        || rule.by_month_day.is_some()
    {
        return None;
    }
    match rule.freq {
        Freq::Daily if rule.by_day.is_empty() => Some(ALL_DAYS),
        Freq::Weekly if !rule.by_day.is_empty() => {
            let mut mask = 0u8;
            for day in &rule.by_day {
                let bit = WEEK.iter().position(|d| d == day)?;
                mask |= 1u8 << bit;
            }
            Some(mask)
        }
        _ => None,
    }
}

/// Strict `HH:MM` (`^([01]\d|2[0-3]):[0-5]\d$`); the error names the field `reminder.time`.
pub fn parse_time_of_day(s: &str) -> Result<Time, ScheduleError> {
    let invalid = || ScheduleError::invalid("reminder.time");
    let b = s.as_bytes();
    if b.len() != 5 || b[2] != b':' {
        return Err(invalid());
    }
    let digit = |i: usize| -> Result<i8, ScheduleError> {
        if b[i].is_ascii_digit() {
            Ok(i8::try_from(b[i] - b'0').map_err(|_| invalid())?)
        } else {
            Err(invalid())
        }
    };
    let hour = digit(0)? * 10 + digit(1)?;
    let minute = digit(3)? * 10 + digit(4)?;
    if hour > 23 || minute > 59 {
        return Err(invalid());
    }
    Time::new(hour, minute, 0, 0).map_err(|_| invalid())
}

/// Days `J-1` to `J+1` (bounds included), `J` being the date of `now` in `tz`.
pub fn check_window(now: Timestamp, tz: &TimeZone) -> (Date, Date) {
    let today = tz.to_datetime(now).date();
    (today.saturating_sub(1.day()), today.saturating_add(1.day()))
}

/// The Monday of the ISO week of `day`.
pub fn week_start(day: Date) -> Date {
    day.saturating_sub(i64::from(day.weekday().to_monday_zero_offset()).days())
}

/// Checks needed in the week starting on `week`: the target, less in the week of `start_on`
/// (min(target, days left)). Same rule as `weekRequired` of the widget.
pub fn week_required(target: u8, week: Date, start_on: Date) -> u8 {
    if week_start(start_on) != week {
        return target;
    }
    let days_left = 7 - start_on.weekday().to_monday_zero_offset();
    target.min(days_left.unsigned_abs())
}

/// Whether the goal of the week starting on `week` is reached (R-21). The checks of the days
/// before `start_on` do not count. `checked` holds each day once.
pub fn week_reached(checked: &[Date], target: u8, week: Date, start_on: Date) -> bool {
    let end = week.saturating_add(6.days());
    let done = checked
        .iter()
        .filter(|day| **day >= week && **day <= end && **day >= start_on)
        .count();
    done >= usize::from(week_required(target, week, start_on))
}

/// The days on which the reminder is silent, `from` to `to` being the check window: its checked
/// days and, for a weekly habit, every day of each week that touches the window and has its goal
/// reached (14 days at most). `checked` covers those weeks in full. Unsorted, may repeat a day.
pub fn muted_days(
    schedule: HabitSchedule,
    start_on: Date,
    checked: &[Date],
    from: Date,
    to: Date,
) -> Vec<Date> {
    let mut days: Vec<Date> = checked
        .iter()
        .copied()
        .filter(|day| *day >= from && *day <= to)
        .collect();
    let HabitSchedule::Weekly { target } = schedule else {
        return days;
    };
    let (first, last) = (week_start(from), week_start(to));
    let weeks = std::iter::once(first).chain((last != first).then_some(last));
    for week in weeks {
        if week_reached(checked, target, week, start_on) {
            days.extend((0..7i64).map(|offset| week.saturating_add(offset.days())));
        }
    }
    days
}

/// D3: the exception keys `<day>T<HH:MM>:00` of the muted days whose resolved instant is after
/// `now` (a key at or before `now` has no effect any more); sorted, unique.
pub fn habit_exdates(
    checked: &[Date],
    time: Time,
    tz: &TimeZone,
    now: Timestamp,
) -> Result<Vec<String>, TimeError> {
    let mut keys = std::collections::BTreeSet::new();
    for day in checked {
        let local = DateTime::from_parts(*day, time);
        if resolve_local(local, tz)? > now {
            keys.insert(format_local_date_time(local));
        }
    }
    Ok(keys.into_iter().collect())
}

/// Last acceptable day for a check or a start: the UTC date of `now` plus one day (time zones go
/// up to UTC+14).
pub fn latest_allowed_day(now: Timestamp) -> Date {
    TimeZone::UTC
        .to_datetime(now)
        .date()
        .saturating_add(1.day())
}
