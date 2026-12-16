//! Same transitions as `src/core/lifecycle/task-reducer.ts`. An event the current status does not allow is an error.
use serde_json::{json, Value};

pub fn reduce_task(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    let status = state.get("status").and_then(|v| v.as_str()).ok_or(())?;
    let kind = event.get("type").and_then(|v| v.as_str()).ok_or(())?;
    match status {
        "draft" => match kind {
            "start-draft" => Ok(queued_first(at)),
            "cancel" => Ok(cancelled_user(at)),
            _ => Err(()),
        },
        "proposed" => match kind {
            "approve-proposal" => Ok(queued_first(at)),
            "decline-proposal" => Ok(json!({"status": "cancelled", "since": at, "by": "user", "reason": "proposal-declined"})),
            "cancel" => Ok(cancelled_user(at)),
            _ => Err(()),
        },
        "queued" => match kind {
            "run-started" => Ok(json!({"status": "running", "since": at, "runId": need_str(event, "runId")?, "workspaceId": need_str(event, "workspaceId")?})),
            "cancel" => Ok(cancelled_user(at)),
            "start-blocked" => start_blocked(state, event, at),
            _ => Err(()),
        },
        "running" => match kind {
            "run-awaiting-input" => awaiting(state, event, at),
            "run-finished" => finished(state, event, at),
            "run-failed" => failed_run(state, event, at),
            "cancel" => Ok(cancelled_user(at)),
            "crash-detected" => Ok(json!({"status": "interrupted", "since": at, "runId": need(state, "runId")?, "workspaceId": need(state, "workspaceId")?})),
            _ => Err(()),
        },
        "needs-decision" => match kind {
            "decision-answered" => answered(state, event, at),
            "decision-deferred" => { same(state, event, "decisionId")?; back_to_run(state, at) }
            "cancel" => Ok(cancelled_user(at)),
            "crash-detected" => Ok(json!({"status": "interrupted", "since": at, "runId": crash_run(state, event)?, "workspaceId": state.get("workspaceId").cloned().unwrap_or(Value::Null)})),
            _ => Err(()),
        },
        "review" => match kind {
            "request-changes" => follow_up(at, &need(state, "workspaceId")?, event),
            "cancel" => Ok(cancelled_user(at)),
            _ => Err(()),
        },
        "interrupted" => match kind {
            "recovery-decided" => recovery(state, event, at),
            "cancel" => Ok(cancelled_user(at)),
            _ => Err(()),
        },
        "done" => match kind {
            "request-changes" => follow_up(at, &need(event, "workspaceId")?, event),
            "cancel" => Ok(cancelled_user(at)),
            _ => Err(()),
        },
        "failed" => match kind {
            "request-changes" => {
                let ws = match state.get("workspaceId") {
                    Some(Value::String(s)) => Value::String(s.clone()),
                    _ => need(event, "workspaceId")?,
                };
                follow_up(at, &ws, event)
            }
            "retry-manually" => retry_manually(state, at),
            "cancel" => Ok(cancelled_user(at)),
            _ => Err(()),
        },
        "cancelled" => Err(()),
        _ => Err(()),
    }
}

fn need(v: &Value, key: &str) -> Result<Value, ()> { v.get(key).cloned().ok_or(()) }

fn need_str(v: &Value, key: &str) -> Result<Value, ()> {
    match v.get(key) {
        Some(Value::String(s)) => Ok(Value::String(s.clone())),
        _ => Err(()),
    }
}

fn same(state: &Value, event: &Value, key: &str) -> Result<(), ()> {
    match (state.get(key), event.get(key)) {
        (Some(Value::String(a)), Some(Value::String(b))) if a == b => Ok(()),
        _ => Err(()),
    }
}

fn queued(at: &str, next: Value, not_before: Value) -> Value {
    json!({"status": "queued", "since": at, "next": next, "notBefore": not_before})
}

fn queued_first(at: &str) -> Value { queued(at, json!({"kind": "first"}), Value::Null) }

fn cancelled_user(at: &str) -> Value {
    json!({"status": "cancelled", "since": at, "by": "user", "reason": "cancelled-by-user"})
}

fn start_blocked(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    let next = state.get("next").ok_or(())?;
    let kind = next.get("kind").and_then(|k| k.as_str()).ok_or(())?;
    let attempts = if kind == "retry" { next.get("attempt").and_then(|n| n.as_i64()).ok_or(())? - 1 } else { 0 };
    let ws = if kind == "first" { Value::Null } else { next.get("workspaceId").cloned().unwrap_or(Value::Null) };
    let failure = event.get("failure").cloned().filter(|f| f.is_object()).ok_or(())?;
    Ok(json!({"status": "failed", "since": at, "failure": failure, "attempts": attempts, "workspaceId": ws}))
}

fn awaiting(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    same(state, event, "runId")?;
    Ok(json!({
        "status": "needs-decision", "since": at,
        "decisionId": need_str(event, "decisionId")?, "decisionKind": need_str(event, "decisionKind")?,
        "waitingRunId": need(state, "runId")?, "workspaceId": need(state, "workspaceId")?,
    }))
}

fn finished(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    same(state, event, "runId")?;
    let result = event.get("result").ok_or(())?;
    let ws = need(state, "workspaceId")?;
    match result.get("kind").and_then(|k| k.as_str()) {
        Some("changes") => Ok(json!({"status": "review", "since": at, "workspaceId": ws, "changeSetId": need_str(result, "changeSetId")?})),
        Some("no-changes") => Ok(json!({"status": "review", "since": at, "workspaceId": ws})),
        Some(_) => Ok(json!({"status": "needs-decision", "since": at, "decisionId": need_str(result, "decisionId")?, "decisionKind": "question", "waitingRunId": Value::Null, "workspaceId": ws})),
        None => Err(()),
    }
}

fn failed_run(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    same(state, event, "runId")?;
    let attempt = event.get("attempt").and_then(|n| n.as_i64()).ok_or(())?;
    let failure = event.get("failure").cloned().filter(|f| f.is_object()).ok_or(())?;
    let ws = need(state, "workspaceId")?;
    match event.get("retryAt") {
        Some(Value::Null) => Ok(json!({"status": "failed", "since": at, "failure": failure, "attempts": attempt, "workspaceId": ws})),
        Some(when) => Ok(queued(at, json!({"kind": "retry", "workspaceId": ws, "attempt": attempt + 1, "after": failure}), when.clone())),
        None => Err(()),
    }
}

fn back_to_run(state: &Value, at: &str) -> Result<Value, ()> {
    let run = state.get("waitingRunId").filter(|v| v.is_string()).cloned().ok_or(())?;
    let ws = state.get("workspaceId").filter(|v| v.is_string()).cloned().ok_or(())?;
    Ok(json!({"status": "running", "since": at, "runId": run, "workspaceId": ws}))
}

fn answered(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    same(state, event, "decisionId")?;
    let then = event.get("then").ok_or(())?;
    match then.get("kind").and_then(|k| k.as_str()) {
        Some("continue-live") => back_to_run(state, at),
        Some("queue") => Ok(queued(at, then.get("next").cloned().filter(|n| n.is_object()).ok_or(())?, Value::Null)),
        _ => Err(()),
    }
}

fn crash_run(state: &Value, event: &Value) -> Result<Value, ()> {
    match event.get("runId") {
        Some(Value::String(s)) => Ok(Value::String(s.clone())),
        Some(Value::Null) | None => Ok(state.get("waitingRunId").cloned().unwrap_or(Value::Null)),
        _ => Err(()),
    }
}

fn follow_up(at: &str, ws: &Value, event: &Value) -> Result<Value, ()> {
    if !ws.is_string() { return Err(()) }
    let message = need_str(event, "message")?;
    let resume = match event.get("resumeSession") {
        Some(Value::String(s)) => Value::String(s.clone()),
        Some(Value::Null) | None => Value::Null,
        _ => return Err(()),
    };
    Ok(queued(at, json!({"kind": "follow-up", "workspaceId": ws, "message": message, "resumeSession": resume}), Value::Null))
}

fn recovery(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    let outcome = event.get("outcome").ok_or(())?;
    match outcome.get("kind").and_then(|k| k.as_str()) {
        Some("auto-resume") => Ok(queued(at, outcome.get("next").cloned().filter(|n| n.is_object()).ok_or(())?, Value::Null)),
        Some("ask-user") => Ok(json!({"status": "needs-decision", "since": at, "decisionId": need_str(outcome, "decisionId")?, "decisionKind": "recovery", "waitingRunId": Value::Null, "workspaceId": state.get("workspaceId").cloned().unwrap_or(Value::Null)})),
        Some("workspace-gone") => Ok(json!({"status": "cancelled", "since": at, "by": "system", "reason": "workspace-gone"})),
        _ => Err(()),
    }
}

fn retry_manually(state: &Value, at: &str) -> Result<Value, ()> {
    if state.get("workspaceId").is_some_and(|v| v.is_null()) { return Ok(queued_first(at)) }
    let ws = need_str(state, "workspaceId")?;
    let attempts = state.get("attempts").and_then(|n| n.as_i64()).ok_or(())?;
    let failure = state.get("failure").cloned().filter(|f| f.is_object()).ok_or(())?;
    Ok(queued(at, json!({"kind": "retry", "workspaceId": ws, "attempt": attempts + 1, "after": failure}), Value::Null))
}
