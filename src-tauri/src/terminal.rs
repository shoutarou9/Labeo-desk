//! In-app terminal: one PTY session per open, output pushed to the main window.
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

struct Session {
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<Session>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn ok_value(value: Value) -> Value {
    json!({ "ok": true, "value": value })
}

fn invalid_request() -> Value {
    json!({ "ok": false, "error": { "kind": "invalid-request", "message": "invalid request" } })
}

fn internal_error() -> Value {
    json!({ "ok": false, "error": { "kind": "internal", "message": "internal error" } })
}

fn clamp_dim(n: u64, fallback: u16) -> u16 {
    let n = if n == 0 { fallback as u64 } else { n };
    n.clamp(1, 500) as u16
}

fn home_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_cwd(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if !trimmed.is_empty() {
        let path = PathBuf::from(trimmed);
        if path.is_dir() {
            return path;
        }
    }
    home_dir()
}

fn shell_command(cwd: &PathBuf) -> CommandBuilder {
    #[cfg(windows)]
    let mut cmd = CommandBuilder::new("powershell.exe");
    #[cfg(not(windows))]
    let mut cmd = CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "sh".into()));
    cmd.cwd(cwd);
    #[cfg(not(windows))]
    cmd.env("TERM", "xterm-256color");
    cmd
}

fn emit_main(app: &AppHandle, event: &str, payload: Value) {
    if app.emit_to("main", event, payload.clone()).is_err() {
        let _ = app.emit(event, payload);
    }
}

fn drop_session(id: &str) {
    let session = SESSIONS.lock().ok().and_then(|mut map| map.remove(id));
    if let Some(session) = session {
        if let Ok(mut child) = session.child.lock() {
            let _ = child.kill();
        }
    }
}

pub fn close_all() {
    let ids: Vec<String> = SESSIONS.lock().map(|map| map.keys().cloned().collect()).unwrap_or_default();
    for id in ids {
        drop_session(&id);
    }
}

fn open_session(app: &AppHandle, request: &Value) -> Value {
    let cwd_raw = request.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
    let cols = clamp_dim(request.get("cols").and_then(|v| v.as_u64()).unwrap_or(80), 80);
    let rows = clamp_dim(request.get("rows").and_then(|v| v.as_u64()).unwrap_or(24), 24);
    let cwd = resolve_cwd(cwd_raw);
    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }) {
        Ok(pair) => pair,
        Err(_) => return internal_error(),
    };
    let child = match pair.slave.spawn_command(shell_command(&cwd)) {
        Ok(child) => child,
        Err(_) => return internal_error(),
    };
    drop(pair.slave);
    let reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(_) => return internal_error(),
    };
    let writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(_) => return internal_error(),
    };
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed).to_string();
    let session = Arc::new(Session {
        writer: Mutex::new(writer),
        master: Mutex::new(pair.master),
        child: Mutex::new(child),
    });
    if let Ok(mut map) = SESSIONS.lock() {
        map.insert(id.clone(), Arc::clone(&session));
    } else {
        return internal_error();
    }
    let app_reader = app.clone();
    let id_reader = id.clone();
    std::thread::spawn(move || {
        let mut reader = reader;
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = String::from_utf8_lossy(&buf[..n]).into_owned();
                    emit_main(&app_reader, "labeo:terminal-data", json!({ "id": id_reader, "data": data }));
                }
                Err(_) => break,
            }
        }
        if let Ok(mut child) = session.child.lock() {
            let _ = child.wait();
        }
        if let Ok(mut map) = SESSIONS.lock() {
            map.remove(&id_reader);
        }
        emit_main(&app_reader, "labeo:terminal-exit", json!({ "id": id_reader }));
    });
    ok_value(json!({ "id": id, "cwd": cwd.to_string_lossy() }))
}

fn with_session(id: &str) -> Option<Arc<Session>> {
    SESSIONS.lock().ok()?.get(id).cloned()
}

fn write_session(request: &Value) -> Value {
    let Some(id) = request.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else { return invalid_request() };
    let Some(data) = request.get("data").and_then(|v| v.as_str()) else { return invalid_request() };
    let Some(session) = with_session(id) else { return ok_value(json!(false)) };
    let Ok(mut writer) = session.writer.lock() else { return internal_error() };
    if writer.write_all(data.as_bytes()).and_then(|_| writer.flush()).is_err() {
        return ok_value(json!(false));
    }
    ok_value(json!(true))
}

fn resize_session(request: &Value) -> Value {
    let Some(id) = request.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else { return invalid_request() };
    let cols = clamp_dim(request.get("cols").and_then(|v| v.as_u64()).unwrap_or(0), 80);
    let rows = clamp_dim(request.get("rows").and_then(|v| v.as_u64()).unwrap_or(0), 24);
    let Some(session) = with_session(id) else { return ok_value(json!(false)) };
    let Ok(master) = session.master.lock() else { return internal_error() };
    if master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).is_err() {
        return ok_value(json!(false));
    }
    ok_value(json!(true))
}

fn close_session(request: &Value) -> Value {
    let Some(id) = request.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else { return invalid_request() };
    drop_session(id);
    ok_value(json!(true))
}

/// `None` when the channel is not a terminal command.
pub fn try_handle(app: &AppHandle, channel: &str, request: &Value) -> Option<Value> {
    Some(match channel {
        "terminal:open" => open_session(app, request),
        "terminal:write" => write_session(request),
        "terminal:resize" => resize_session(request),
        "terminal:close" => close_session(request),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::{clamp_dim, home_dir, resolve_cwd, shell_command};
    use portable_pty::{native_pty_system, PtySize};

    #[test]
    fn clamps_pty_size_and_falls_back_when_cwd_is_missing() {
        assert_eq!(clamp_dim(0, 80), 80);
        assert_eq!(clamp_dim(900, 80), 500);
        assert_eq!(clamp_dim(40, 80), 40);
        let missing = resolve_cwd("Z:\\labeo-terminal-missing-cwd");
        assert!(missing.is_dir() || missing.as_os_str() == ".");
        let home = resolve_cwd("");
        assert_eq!(home, resolve_cwd("   "));
    }

    #[test]
    fn spawns_the_platform_shell_in_a_pty() {
        let pty_system = native_pty_system();
        let pair = pty_system.openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 }).expect("pty");
        let mut child = pair.slave.spawn_command(shell_command(&home_dir())).expect("shell");
        let _ = child.kill();
        let _ = child.wait();
    }
}
