//! Time, in the two forms the stored files use.

use chrono::{DateTime, SecondsFormat, Utc};

pub fn now_ms() -> u64 {
    u64::try_from(Utc::now().timestamp_millis()).unwrap_or(0)
}

/// `2026-12-28T02:17:26.123Z`, as JavaScript writes it.
pub fn text(ms: u64) -> String {
    let time = i64::try_from(ms).ok().and_then(DateTime::from_timestamp_millis).unwrap_or(DateTime::UNIX_EPOCH);
    time.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn is_time(text: &str) -> bool {
    DateTime::parse_from_rfc3339(text).is_ok()
}
