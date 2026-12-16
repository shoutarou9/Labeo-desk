//! Which queued tasks to start. Same rules as `src/app/scheduler/scheduler.ts`: oldest `since`, `notBefore` already due, skip ids already started, cap the total running.
use std::collections::HashSet;

use serde_json::Value;

pub fn pick_queued(docs: &[Value], running: &HashSet<String>, now_ms: i64, limit: usize) -> Vec<String> {
    let slots = limit.saturating_sub(running.len());
    if slots == 0 { return Vec::new(); }
    let mut items = Vec::new();
    for doc in docs {
        let Some(id) = doc.get("id").and_then(|v| v.as_str()) else { continue };
        if running.contains(id) { continue; }
        let Some(state) = doc.get("state") else { continue };
        if state.get("status").and_then(|v| v.as_str()) != Some("queued") { continue; }
        if !due(state, now_ms) { continue; }
        let since = state.get("since").and_then(|v| v.as_str()).unwrap_or("");
        items.push((since.to_string(), id.to_string()));
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));
    items.into_iter().take(slots).map(|(_, id)| id).collect()
}

fn due(state: &Value, now_ms: i64) -> bool {
    match state.get("notBefore") {
        Some(Value::Null) => true,
        Some(Value::String(s)) => parse_iso_ms(s).is_some_and(|t| t <= now_ms),
        _ => false,
    }
}

/// `Date.parse` for the timestamps this app stores (`YYYY-MM-DDTHH:MM:SS.sssZ`). Anything else is not due.
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 24 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' || b[19] != b'.' || b[23] != b'Z' {
        return None;
    }
    let y: i64 = s[0..4].parse().ok()?;
    let mo: u64 = s[5..7].parse().ok()?;
    let d: u64 = s[8..10].parse().ok()?;
    let h: u64 = s[11..13].parse().ok()?;
    let mi: u64 = s[14..16].parse().ok()?;
    let se: u64 = s[17..19].parse().ok()?;
    let ms: u64 = s[20..23].parse().ok()?;
    if !(1..=12).contains(&mo) || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59 { return None; }
    let days = days_from_civil(y, mo, d)?;
    Some(days * 86_400_000 + h as i64 * 3_600_000 + mi as i64 * 60_000 + se as i64 * 1_000 + ms as i64)
}

fn days_from_civil(mut y: i64, m: u64, d: u64) -> Option<i64> {
    if m <= 2 { y -= 1; }
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = u64::try_from(y - era * 400).ok()?;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + i64::try_from(doe).ok()? - 719_468)
}
