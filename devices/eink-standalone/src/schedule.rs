use chrono::{DateTime, FixedOffset, Timelike, Utc};
use serde::{Deserialize, Serialize};

use crate::config::ScheduleConfig;
use crate::time_utils::format_epoch_ms_with_offset;

pub const MIN_REFRESH_SECONDS: u32 = 15;
pub const MAX_REFRESH_SECONDS: u32 = 86_400;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextSleepPlan {
    pub seconds: u32,
    pub expected_next_wake_at: String,
    pub in_night_sleep: bool,
}

fn is_hour_inside_window(hour: u8, start_hour: u8, end_hour: u8) -> bool {
    if start_hour == end_hour {
        return false;
    }
    if start_hour > end_hour {
        // Cross-midnight window, e.g. 23:00 -> 07:00
        hour >= start_hour || hour < end_hour
    } else {
        // Same-day window, e.g. 01:00 -> 06:00
        hour >= start_hour && hour < end_hour
    }
}

fn compute_seconds_until_local_hour(hour: u32, minute: u32, second: u32, target_hour: u8) -> u32 {
    let current_sec = (hour * 3600 + minute * 60 + second) as i64;
    let target_sec = (target_hour as i64) * 3600;
    let mut diff = target_sec - current_sec;
    if diff <= 0 {
        diff += 24 * 3600;
    }
    diff as u32
}

/// Mirror of `computeNextPullRefreshSeconds` from `apps/api/src/services/kindle-pull-schedule.ts`.
pub fn compute_next_sleep_plan(now: DateTime<Utc>, cfg: &ScheduleConfig) -> NextSleepPlan {
    let base_seconds = cfg
        .refresh_interval_seconds
        .clamp(MIN_REFRESH_SECONDS, MAX_REFRESH_SECONDS);
    let offset_seconds = cfg.timezone_offset_minutes * 60;
    let offset = FixedOffset::east_opt(offset_seconds)
        .unwrap_or_else(|| FixedOffset::east_opt(8 * 3600).expect("valid +08:00"));
    let local = now.with_timezone(&offset);
    let hour = local.hour() as u8;

    let in_night_sleep = cfg.night_sleep_enabled
        && is_hour_inside_window(hour, cfg.night_start_hour, cfg.night_end_hour);

    let seconds = if in_night_sleep {
        let until_wake = compute_seconds_until_local_hour(
            local.hour(),
            local.minute(),
            local.second(),
            cfg.night_end_hour,
        );
        until_wake.min(MAX_REFRESH_SECONDS).max(base_seconds)
    } else {
        base_seconds
    };

    let wake_ms = now.timestamp_millis() + (seconds as i64) * 1000;
    let expected_next_wake_at = format_epoch_ms_with_offset(wake_ms, offset_seconds);

    NextSleepPlan {
        seconds,
        expected_next_wake_at,
        in_night_sleep,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_utc(iso: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(iso)
            .expect("valid iso")
            .with_timezone(&Utc)
    }

    #[test]
    fn daytime_uses_base_interval() {
        let cfg = ScheduleConfig::default();
        let plan = compute_next_sleep_plan(parse_utc("2026-12-14T14:00:00+08:00"), &cfg);
        assert_eq!(plan.seconds, 1800);
        assert!(!plan.in_night_sleep);
        assert_eq!(plan.expected_next_wake_at, "2026-12-14T14:30:00+08:00");
    }

    #[test]
    fn cross_midnight_night_sleep_wakes_at_end_hour() {
        let cfg = ScheduleConfig::default(); // 23:00 -> 07:00
        let late = compute_next_sleep_plan(parse_utc("2026-12-14T23:30:00+08:00"), &cfg);
        assert!(late.in_night_sleep);
        assert_eq!(late.seconds, 7 * 3600 + 30 * 60);
        assert_eq!(late.expected_next_wake_at, "2026-12-15T07:00:00+08:00");

        let early = compute_next_sleep_plan(parse_utc("2026-12-15T02:00:00+08:00"), &cfg);
        assert!(early.in_night_sleep);
        assert_eq!(early.seconds, 5 * 3600);
        assert_eq!(early.expected_next_wake_at, "2026-12-15T07:00:00+08:00");
    }

    #[test]
    fn same_day_night_window_and_disabled() {
        let mut cfg = ScheduleConfig {
            night_start_hour: 1,
            night_end_hour: 6,
            ..ScheduleConfig::default()
        };
        let in_win = compute_next_sleep_plan(parse_utc("2026-12-15T01:30:00+08:00"), &cfg);
        assert!(in_win.in_night_sleep);
        assert_eq!(in_win.seconds, 4 * 3600 + 30 * 60);

        cfg.night_sleep_enabled = false;
        let disabled = compute_next_sleep_plan(parse_utc("2026-12-15T01:30:00+08:00"), &cfg);
        assert!(!disabled.in_night_sleep);
        assert_eq!(disabled.seconds, 1800);
    }
}
