//! Run transitions. Same rules as `src/core/lifecycle/run-reducer.ts`. An event the current status does not allow is an error.
use serde_json::{json, Value};

/// Allowed next statuses, in the same order as `RUN_TRANSITIONS`.
pub const RUN_TRANSITIONS: &[(&str, &[&str])] = &[
    ("preparing", &["running", "failed", "cancelled", "interrupted"]),
    ("running", &["awaiting-input", "collecting", "failed", "cancelled", "interrupted"]),
    ("awaiting-input", &["running", "failed", "cancelled", "interrupted"]),
    ("collecting", &["succeeded", "failed", "interrupted"]),
    ("succeeded", &[]),
    ("failed", &[]),
    ("cancelled", &[]),
    ("interrupted", &[]),
];

pub fn reduce_run(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    let status = state.get("status").and_then(|v| v.as_str()).ok_or(())?;
    let kind = event.get("type").and_then(|v| v.as_str()).ok_or(())?;
    let next = match status {
        "preparing" => preparing(state, event, kind, at)?,
        "running" => running(state, event, kind, at)?,
        "awaiting-input" => awaiting(state, event, kind, at)?,
        "collecting" => collecting(state, event, kind, at)?,
        "succeeded" | "failed" | "cancelled" | "interrupted" => return Err(()),
        _ => return Err(()),
    };
    let to = next.get("status").and_then(|v| v.as_str()).ok_or(())?;
    if !RUN_TRANSITIONS.iter().any(|(from, tos)| *from == status && tos.contains(&to)) { return Err(()) }
    Ok(next)
}

/// `crash-detected`. Active runs become `interrupted`; a finished run is an error.
pub fn crash_detected(state: &Value, at: &str) -> Result<Value, ()> {
    let status = state.get("status").and_then(|v| v.as_str()).ok_or(())?;
    let session = match status {
        "preparing" => Value::Null,
        "running" | "awaiting-input" | "collecting" => session_ref(state)?,
        _ => return Err(()),
    };
    Ok(json!({"status": "interrupted", "since": at, "lastActiveStatus": status, "sessionRef": session}))
}

fn preparing(state: &Value, event: &Value, kind: &str, at: &str) -> Result<Value, ()> {
    match kind {
        "spawned" => Ok(json!({"status": "running", "since": at, "pid": number(event, "pid")?, "sessionRef": session_or_null(event)?, "lastEventAt": at})),
        "prepare-failed" => Ok(json!({"status": "failed", "since": at, "failure": object(event, "failure")?, "sessionRef": Value::Null, "usage": Value::Null})),
        "cancelled" => Ok(json!({"status": "cancelled", "since": at, "sessionRef": Value::Null})),
        "crash-detected" => crash_detected(state, at),
        _ => Err(()),
    }
}

fn running(state: &Value, event: &Value, kind: &str, at: &str) -> Result<Value, ()> {
    match kind {
        "decision-needed" => Ok(json!({"status": "awaiting-input", "since": at, "pid": number(state, "pid")?, "sessionRef": session_ref(state)?, "decisionId": string_val(event, "decisionId")?})),
        "finished" => finished(state, event, at),
        "timed-out" => Ok(failed(at, &timeout_failure(event)?, &session_ref(state)?, &Value::Null)),
        "protocol-error" => Ok(failed(at, &protocol_failure(event)?, &session_ref(state)?, &Value::Null)),
        "cancelled" => Ok(json!({"status": "cancelled", "since": at, "sessionRef": session_ref(state)?})),
        "crash-detected" => crash_detected(state, at),
        _ => Err(()),
    }
}

fn awaiting(state: &Value, event: &Value, kind: &str, at: &str) -> Result<Value, ()> {
    match kind {
        "answer-delivered" | "decision-deferred" => Ok(json!({"status": "running", "since": at, "pid": number(state, "pid")?, "sessionRef": session_ref(state)?, "lastEventAt": at})),
        "timed-out" => Ok(failed(at, &timeout_failure(event)?, &session_ref(state)?, &Value::Null)),
        "protocol-error" => Ok(failed(at, &protocol_failure(event)?, &session_ref(state)?, &Value::Null)),
        "cancelled" => Ok(json!({"status": "cancelled", "since": at, "sessionRef": session_ref(state)?})),
        "crash-detected" => crash_detected(state, at),
        _ => Err(()),
    }
}

fn collecting(state: &Value, event: &Value, kind: &str, at: &str) -> Result<Value, ()> {
    match kind {
        "collected" => Ok(json!({"status": "succeeded", "since": at, "result": object(event, "result")?, "sessionRef": session_ref(state)?, "usage": usage_of(event)?})),
        "collect-failed" => Ok(failed(at, &object(event, "failure")?, &session_ref(state)?, &Value::Null)),
        "crash-detected" => crash_detected(state, at),
        _ => Err(()),
    }
}

fn finished(state: &Value, event: &Value, at: &str) -> Result<Value, ()> {
    let report = event.get("report").filter(|v| v.is_object()).ok_or(())?;
    let outcome = report.get("outcome").filter(|v| v.is_object()).ok_or(())?;
    let session = match report.get("sessionRef") {
        Some(Value::String(s)) => Value::String(s.clone()),
        Some(Value::Null) | None => session_ref(state)?,
        _ => return Err(()),
    };
    match outcome.get("kind").and_then(|v| v.as_str()) {
        Some("completed" | "asked-user") => Ok(json!({"status": "collecting", "since": at, "sessionRef": session})),
        Some("cancelled") => Ok(json!({"status": "cancelled", "since": at, "sessionRef": session})),
        Some("agent-error" | "crashed") => Ok(failed(at, &failure_from_report(outcome)?, &session, &usage_of(report)?)),
        _ => Err(()),
    }
}

fn failed(at: &str, failure: &Value, session: &Value, usage: &Value) -> Value {
    json!({"status": "failed", "since": at, "failure": failure, "sessionRef": session, "usage": usage})
}

fn failure_from_report(outcome: &Value) -> Result<Value, ()> {
    match outcome.get("kind").and_then(|v| v.as_str()) {
        Some("crashed") => {
            let exit = match outcome.get("exitCode") {
                Some(Value::Null) => Value::Null,
                Some(n) if n.is_number() => n.clone(),
                _ => return Err(()),
            };
            Ok(json!({"kind": "agent-crashed", "exitCode": exit}))
        }
        Some("agent-error") => {
            let category = outcome.get("category").and_then(|v| v.as_str()).ok_or(())?;
            let message = outcome.get("message").and_then(|v| v.as_str()).ok_or(())?;
            match category {
                "auth" => {
                    let detail = scrub_failure_detail(message);
                    if detail.is_empty() { Ok(json!({"kind": "auth-required", "loginHint": "agent.auth.signInAgain"})) }
                    else { Ok(json!({"kind": "auth-required", "loginHint": "agent.auth.signInAgain", "detail": detail})) }
                }
                "rate-limit" => Ok(json!({"kind": "rate-limited", "retryAfter": Value::Null})),
                "quota" => Ok(json!({"kind": "quota-exhausted"})),
                "context-overflow" | "invalid-request" | "tool-failure" | "unknown" => Ok(json!({"kind": "agent-error", "message": message, "category": category})),
                _ => Err(()),
            }
        }
        _ => Err(()),
    }
}

/// Same scrub as `scrubFailureDetail`: emails and key-like tokens, one line, capped.
fn scrub_failure_detail(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let chars = replace_spans(&chars, email_at, "[email]");
    let chars = replace_spans(&chars, secret_at, "[redacted]");
    let mut flat = String::new();
    let mut spaced = false;
    for c in chars {
        if c.is_whitespace() {
            if !spaced { flat.push(' '); }
            spaced = true;
        } else {
            flat.push(c);
            spaced = false;
        }
    }
    let flat = flat.trim();
    let count = flat.chars().count();
    if count > 300 {
        let kept: String = flat.chars().take(300).collect();
        format!("{kept}…")
    } else {
        flat.to_string()
    }
}

fn replace_spans(chars: &[char], finder: fn(&[char], usize) -> Option<usize>, token: &str) -> Vec<char> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if let Some(n) = finder(chars, i) {
            out.extend(token.chars());
            i = n;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

fn is_word_char(c: char) -> bool { c.is_ascii_alphanumeric() || c == '_' }

fn boundary(chars: &[char], i: usize) -> bool {
    let left = i > 0 && is_word_char(chars[i - 1]);
    let right = i < chars.len() && is_word_char(chars[i]);
    left != right
}

fn email_at(chars: &[char], i: usize) -> Option<usize> {
    let local = |c: char| is_word_char(c) || c == '.' || c == '+' || c == '-';
    let label = |c: char| is_word_char(c) || c == '-';
    let mut j = i;
    if j >= chars.len() || !local(chars[j]) { return None }
    while j < chars.len() && local(chars[j]) { j += 1; }
    if j == i || j >= chars.len() || chars[j] != '@' { return None }
    j += 1;
    let domain = j;
    while j < chars.len() && label(chars[j]) { j += 1; }
    if j == domain { return None }
    let mut dots = 0;
    loop {
        if j >= chars.len() || chars[j] != '.' { break; }
        let dot = j;
        j += 1;
        let start = j;
        while j < chars.len() && label(chars[j]) { j += 1; }
        if j == start { j = dot; break; }
        dots += 1;
    }
    if dots < 1 { None } else { Some(j) }
}

fn secret_at(chars: &[char], i: usize) -> Option<usize> {
    if !boundary(chars, i) { return None }
    if let Some(n) = sk_at(chars, i) { return Some(n) }
    if let Some(n) = jwt_at(chars, i) { return Some(n) }
    long_at(chars, i)
}

fn sk_at(chars: &[char], i: usize) -> Option<usize> {
    if i + 3 > chars.len() || chars[i] != 's' || chars[i + 1] != 'k' || chars[i + 2] != '-' { return None }
    let body = i + 3;
    let mut j = body;
    while j < chars.len() && (is_word_char(chars[j]) || chars[j] == '-') { j += 1; }
    while j >= body + 8 {
        if boundary(chars, j) { return Some(j); }
        j -= 1;
    }
    None
}

fn jwt_at(chars: &[char], i: usize) -> Option<usize> {
    if i + 3 > chars.len() || chars[i] != 'e' || chars[i + 1] != 'y' || chars[i + 2] != 'J' { return None }
    let body = i + 3;
    let mut j = body;
    while j < chars.len() && (is_word_char(chars[j]) || chars[j] == '-') { j += 1; }
    if j - body < 10 || j >= chars.len() || chars[j] != '.' { return None }
    let tail = |c: char| is_word_char(c) || c == '.' || c == '-';
    let mut k = j + 1;
    if k >= chars.len() || !tail(chars[k]) { return None }
    while k < chars.len() && tail(chars[k]) { k += 1; }
    while k > j + 1 {
        if boundary(chars, k) { return Some(k); }
        k -= 1;
    }
    None
}

fn long_at(chars: &[char], i: usize) -> Option<usize> {
    let token = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    if i >= chars.len() || !token(chars[i]) { return None }
    let mut j = i;
    while j < chars.len() && token(chars[j]) { j += 1; }
    if j - i < 40 { return None }
    while j >= i + 40 {
        if boundary(chars, j) { return Some(j); }
        j -= 1;
    }
    None
}

fn session_ref(state: &Value) -> Result<Value, ()> {
    match state.get("sessionRef") {
        Some(Value::String(s)) => Ok(Value::String(s.clone())),
        Some(Value::Null) | None => Ok(Value::Null),
        _ => Err(()),
    }
}

fn session_or_null(v: &Value) -> Result<Value, ()> {
    match v.get("sessionRef") {
        Some(Value::String(s)) => Ok(Value::String(s.clone())),
        Some(Value::Null) => Ok(Value::Null),
        _ => Err(()),
    }
}

fn number(v: &Value, key: &str) -> Result<Value, ()> {
    v.get(key).filter(|n| n.is_number()).cloned().ok_or(())
}

fn object(v: &Value, key: &str) -> Result<Value, ()> {
    v.get(key).filter(|x| x.is_object()).cloned().ok_or(())
}

fn string_val(v: &Value, key: &str) -> Result<Value, ()> {
    match v.get(key) {
        Some(Value::String(s)) => Ok(Value::String(s.clone())),
        _ => Err(()),
    }
}

fn usage_of(v: &Value) -> Result<Value, ()> {
    match v.get("usage") {
        None | Some(Value::Null) => Ok(Value::Null),
        Some(u) if u.is_object() => Ok(u.clone()),
        _ => Err(()),
    }
}

fn timeout_failure(event: &Value) -> Result<Value, ()> {
    let limit = event.get("limit").and_then(|v| v.as_str()).ok_or(())?;
    if limit != "wall-clock" && limit != "idle" { return Err(()) }
    Ok(json!({"kind": "timeout", "limit": limit, "limitMs": number(event, "limitMs")?}))
}

fn protocol_failure(event: &Value) -> Result<Value, ()> {
    let message = event.get("message").and_then(|v| v.as_str()).ok_or(())?;
    Ok(json!({"kind": "protocol-error", "message": message}))
}
