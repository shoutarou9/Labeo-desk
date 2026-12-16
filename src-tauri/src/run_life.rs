//! `crash-detected` for a run. Same interrupted state as `src/core/lifecycle/run-reducer.ts`.
use serde_json::{json, Value};

pub fn crash_detected(state: &Value, at: &str) -> Result<Value, ()> {
    let status = state.get("status").and_then(|v| v.as_str()).ok_or(())?;
    let session = match status {
        "preparing" => Value::Null,
        "running" | "awaiting-input" | "collecting" => session_ref(state)?,
        _ => return Err(()),
    };
    Ok(json!({"status": "interrupted", "since": at, "lastActiveStatus": status, "sessionRef": session}))
}

fn session_ref(state: &Value) -> Result<Value, ()> {
    match state.get("sessionRef") {
        Some(Value::String(s)) => Ok(Value::String(s.clone())),
        Some(Value::Null) | None => Ok(Value::Null),
        _ => Err(()),
    }
}
