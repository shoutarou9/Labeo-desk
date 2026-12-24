#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl};
use tauri_plugin_updater::UpdaterExt;

mod run_life;
mod schedule;
mod task_life;
mod terminal;

struct Waiters {
    dead: bool,
    next: u64,
    pending: HashMap<u64, Sender<Value>>,
}

struct Sidecar {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    waiters: Mutex<Waiters>,
}

fn internal_error() -> Value {
    json!({ "ok": false, "error": { "kind": "internal", "message": "internal error" } })
}

enum Line {
    Reply { id: u64, reply: Value },
    Event { channel: String, payload: Value },
    Dialog { id: u64, kind: String, extensions: Vec<String> },
    Host { kind: &'static str, script: String },
    Tray { running: u32, status: String, open: String, quit: String },
    Message { id: u64, level: &'static str, title: String, message: String, detail: String, buttons: Vec<String> },
    Secret(SecretCall),
    Save { id: u64, changes: Value },
    Task(TaskAsk),
    Run(RunAsk),
    Update { id: u64, install: bool },
    SchedReady,
    SchedCheck,
    Unknown,
}

enum TaskAsk {
    Transition { id: u64, task_id: String, event: Value },
    CancelIdle { id: u64, task_id: String },
    Delete { id: u64, task_id: String },
    Create { id: u64, request: Value },
    SetModel { id: u64, task_id: String, model: Option<String> },
    SetEffort { id: u64, task_id: String, effort: Option<String> },
    Bad { id: u64 },
}

enum RunAsk {
    SaveWorkspace { id: u64, workspace: Value },
    StartBlocked { id: u64, task_id: String, failure: Value },
    Begin { id: u64, run: Value },
    PrepareFailed { id: u64, task_id: String, run_id: String, failure: Value },
    Spawned { id: u64, run_id: String },
    SessionRef { id: u64, run_id: String, session_ref: String },
    OpenDecision { id: u64, decision: Value },
    SessionEnded { id: u64, run_id: String },
    StopWaiting { id: u64, run_id: String },
    SetAgent { id: u64, run_id: String, agent_id: String, model: Value, failed_over: Option<Value> },
    Finished { id: u64, run_id: String, report: Value },
    RunFailed { id: u64, task_id: String, run_id: String, attempt: i64, failure: Value },
    CancelTask { id: u64, task_id: String },
    CollectFailed { id: u64, run_id: String, task_id: String, run_failure: Value, task_failure: Value },
    Collected { id: u64, run_id: String, task_id: String, workspace_id: String, head_sha: String, usage: Value, result: Value, change_set: Option<Value> },
    AnswerLive { id: u64, decision_id: String, answer: Value },
    AnswerTurn { id: u64, decision_id: String, answer: Value },
    AnswerRecovery { id: u64, decision_id: String, answer: Value },
    McpPending { id: u64, decision_id: String, run_id: String, task_id: String },
    ChatUpdated { id: u64, chat_id: String },
    ReleaseWorkspace { id: u64, workspace_id: String },
    Bad { id: u64 },
}

enum SecretCall {
    Put { id: u64, secret_ref: String, label: String, value: String, created: String },
    Reveal { id: u64, secret_ref: String },
    Remove { id: u64, secret_ref: String },
    Bad { id: u64 },
}

static QUITTING: AtomicBool = AtomicBool::new(false);
static SCHED_READY: AtomicBool = AtomicBool::new(false);
/// Set on the first ready, before recovery. A second ready does not recover or arm again.
static STARTUP_ONCE: AtomicBool = AtomicBool::new(false);
static SCHED_RUNNING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
const SCHED_LIMIT: usize = 3;
static DATA_ROOT: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);
static WRITE_GATE: Mutex<()> = Mutex::new(());
static RUNNING: AtomicU32 = AtomicU32::new(0);
static NEED: AtomicU32 = AtomicU32::new(0);

fn known_host(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "reload" => "reload",
        "force-reload" => "force-reload",
        "zoom-reset" => "zoom-reset",
        "zoom-in" => "zoom-in",
        "zoom-out" => "zoom-out",
        "devtools" => "devtools",
        "fullscreen" => "fullscreen",
        "minimize" => "minimize",
        "toggle-maximize" => "toggle-maximize",
        "close" => "close",
        "about" => "about",
        "quit" => "quit",
        "eval" => "eval",
        _ => return None,
    })
}

fn parse_secret(id: u64, v: &Value) -> Option<Line> {
    let kind = v.get("secret")?.as_str()?;
    let secret_ref = v.get("ref").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let call = match kind {
        "put" => match (v.get("label").and_then(|x| x.as_str()), v.get("value").and_then(|x| x.as_str()), v.get("createdAt").and_then(|x| x.as_str())) {
            (Some(label), Some(value), Some(created)) if !secret_ref.is_empty() => SecretCall::Put { id, secret_ref, label: label.to_string(), value: value.to_string(), created: created.to_string() },
            _ => SecretCall::Bad { id },
        },
        "reveal" | "remove" if !secret_ref.is_empty() => if kind == "reveal" { SecretCall::Reveal { id, secret_ref } } else { SecretCall::Remove { id, secret_ref } },
        "reveal" | "remove" => SecretCall::Bad { id },
        _ => return None,
    };
    Some(Line::Secret(call))
}

fn parse_line(line: &str) -> Line {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return Line::Unknown };
    match v.get("scheduler").and_then(|s| s.as_str()) {
        Some("ready") => return Line::SchedReady,
        Some("check") => return Line::SchedCheck,
        Some(_) => return Line::Unknown,
        None => {}
    }
    if let Some(id) = v.get("id").and_then(|x| x.as_u64()) {
        if let Some(kind) = v.get("task").and_then(|t| t.as_str()) {
            return parse_task_ask(id, kind, &v);
        }
        if let Some(kind) = v.get("run").and_then(|t| t.as_str()) {
            return parse_run_ask(id, kind, &v);
        }
        if let Some(changes) = v.get("changes") {
            return Line::Save { id, changes: changes.clone() };
        }
        if v.get("secret").is_some() {
            if let Some(line) = parse_secret(id, &v) { return line; }
        }
        if let Some(reply) = v.get("reply") {
            return Line::Reply { id, reply: reply.clone() };
        }
        if let Some(kind) = v.get("update").and_then(|x| x.as_str()) {
            if matches!(kind, "check" | "install") {
                return Line::Update { id, install: kind == "install" };
            }
        }
        if let Some(kind) = v.get("dialog").and_then(|x| x.as_str()) {
            if matches!(kind, "pick-folder" | "pick-files") {
                let extensions = v.get("extensions").and_then(|x| x.as_array()).map(|a| {
                    a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect()
                }).unwrap_or_default();
                return Line::Dialog { id, kind: kind.to_string(), extensions };
            }
            if kind == "message" {
                let Some(level) = v.get("level").and_then(|x| x.as_str()).and_then(|s| match s {
                    "info" => Some("info"),
                    "error" => Some("error"),
                    "question" => Some("question"),
                    _ => None,
                }) else { return Line::Unknown };
                let message = v.get("message").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let buttons = v.get("buttons").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect::<Vec<_>>()).unwrap_or_default();
                if message.is_empty() || buttons.is_empty() { return Line::Unknown; }
                return Line::Message {
                    id,
                    level,
                    title: v.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    message,
                    detail: v.get("detail").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    buttons,
                };
            }
        }
    }
    if let Some(channel) = v.get("channel").and_then(|x| x.as_str()) {
        if matches!(channel, "labeo:events" | "labeo:activity" | "labeo:sign-in" | "labeo:notifications" | "labeo:menu-command" | "labeo:navigate" | "labeo:update-status" | "labeo:terminal-run") {
            return Line::Event { channel: channel.to_string(), payload: v.get("payload").cloned().unwrap_or(Value::Null) };
        }
    }
    if v.get("host").and_then(|x| x.as_str()) == Some("tray") {
        let Some(running) = v.get("running").and_then(|x| x.as_u64()) else { return Line::Unknown };
        let Some(status) = v.get("status").and_then(|x| x.as_str()) else { return Line::Unknown };
        let Some(open) = v.get("open").and_then(|x| x.as_str()) else { return Line::Unknown };
        let Some(quit) = v.get("quit").and_then(|x| x.as_str()) else { return Line::Unknown };
        return Line::Tray { running: running as u32, status: status.to_string(), open: open.to_string(), quit: quit.to_string() };
    }
    if let Some(kind) = v.get("host").and_then(|x| x.as_str()).and_then(known_host) {
        if kind == "eval" {
            let Some(script) = v.get("script").and_then(|x| x.as_str()) else { return Line::Unknown };
            return Line::Host { kind, script: script.to_string() };
        }
        return Line::Host { kind, script: String::new() };
    }
    Line::Unknown
}

fn parse_task_ask(id: u64, kind: &str, v: &Value) -> Line {
    let task_id = v.get("taskId").and_then(|t| t.as_str()).filter(|s| is_id(s)).map(str::to_string);
    if kind == "create" {
        let ask = match v.get("request").filter(|r| r.is_object()) {
            Some(request) => TaskAsk::Create { id, request: request.clone() },
            None => TaskAsk::Bad { id },
        };
        return Line::Task(ask);
    }
    if kind == "set-model" || kind == "set-effort" {
        let ask = match (task_id, v.get(if kind == "set-model" { "model" } else { "effort" })) {
            (Some(task_id), Some(Value::Null)) => if kind == "set-model" { TaskAsk::SetModel { id, task_id, model: None } } else { TaskAsk::SetEffort { id, task_id, effort: None } },
            (Some(task_id), Some(Value::String(text))) if is_text(text, if kind == "set-model" { 200 } else { 100 }) && (kind != "set-model" || !text.is_empty()) => {
                if kind == "set-model" { TaskAsk::SetModel { id, task_id, model: Some(text.clone()) } } else { TaskAsk::SetEffort { id, task_id, effort: Some(text.clone()) } }
            }
            _ => TaskAsk::Bad { id },
        };
        return Line::Task(ask);
    }
    let ask = match (kind, task_id) {
        ("transition", Some(task_id)) => match v.get("event").filter(|e| e.is_object()) {
            Some(event) => TaskAsk::Transition { id, task_id, event: event.clone() },
            None => TaskAsk::Bad { id },
        },
        ("cancel-idle", Some(task_id)) => TaskAsk::CancelIdle { id, task_id },
        ("delete", Some(task_id)) => TaskAsk::Delete { id, task_id },
        ("transition" | "cancel-idle" | "delete", None) => TaskAsk::Bad { id },
        _ => return Line::Unknown,
    };
    Line::Task(ask)
}

fn task_ask_id(ask: &TaskAsk) -> u64 {
    match ask {
        TaskAsk::Transition { id, .. } | TaskAsk::CancelIdle { id, .. } | TaskAsk::Delete { id, .. }
        | TaskAsk::Create { id, .. } | TaskAsk::SetModel { id, .. } | TaskAsk::SetEffort { id, .. } | TaskAsk::Bad { id } => *id,
    }
}

fn ask_id(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|t| t.as_str()).filter(|s| is_id(s)).map(str::to_string)
}

fn parse_run_ask(id: u64, kind: &str, v: &Value) -> Line {
    let task_id = ask_id(v, "taskId");
    let run_id = ask_id(v, "runId");
    let ask = match kind {
        "save-workspace" => match v.get("workspace").filter(|w| w.is_object() && w.get("id").and_then(|i| i.as_str()).is_some_and(is_id)) {
            Some(workspace) => RunAsk::SaveWorkspace { id, workspace: workspace.clone() },
            None => RunAsk::Bad { id },
        },
        "start-blocked" => match (task_id, v.get("failure").filter(|f| f.is_object())) {
            (Some(task_id), Some(failure)) => RunAsk::StartBlocked { id, task_id, failure: failure.clone() },
            _ => RunAsk::Bad { id },
        },
        "begin" => match v.get("record").filter(|r| r.is_object()) {
            Some(run) if run.get("id").and_then(|i| i.as_str()).is_some_and(is_id)
                && run.get("taskId").and_then(|i| i.as_str()).is_some_and(is_id)
                && run.get("state").and_then(|s| s.get("status")).and_then(|s| s.as_str()) == Some("preparing") => RunAsk::Begin { id, run: run.clone() },
            _ => RunAsk::Bad { id },
        },
        "prepare-failed" => match (task_id, run_id, v.get("failure").filter(|f| f.is_object())) {
            (Some(task_id), Some(run_id), Some(failure)) => RunAsk::PrepareFailed { id, task_id, run_id, failure: failure.clone() },
            _ => RunAsk::Bad { id },
        },
        "spawned" => match run_id { Some(run_id) => RunAsk::Spawned { id, run_id }, None => RunAsk::Bad { id } },
        "session-ref" => match (run_id, v.get("sessionRef").and_then(|s| s.as_str()).filter(|s| !s.is_empty() && s.len() <= 2000)) {
            (Some(run_id), Some(session_ref)) => RunAsk::SessionRef { id, run_id, session_ref: session_ref.to_string() },
            _ => RunAsk::Bad { id },
        },
        "open-decision" => match v.get("decision").filter(|d| d.is_object() && d.get("id").and_then(|i| i.as_str()).is_some_and(is_id)) {
            Some(decision) => RunAsk::OpenDecision { id, decision: decision.clone() },
            None => RunAsk::Bad { id },
        },
        "session-ended" => match run_id { Some(run_id) => RunAsk::SessionEnded { id, run_id }, None => RunAsk::Bad { id } },
        "stop-waiting" => match run_id { Some(run_id) => RunAsk::StopWaiting { id, run_id }, None => RunAsk::Bad { id } },
        "set-agent" => match (run_id, v.get("agentId").and_then(|a| a.as_str()).filter(|s| is_id(s)), v.get("model")) {
            (Some(run_id), Some(agent_id), Some(Value::Null)) => RunAsk::SetAgent { id, run_id, agent_id: agent_id.to_string(), model: Value::Null, failed_over: v.get("failedOverFrom").filter(|f| f.is_object()).cloned() },
            (Some(run_id), Some(agent_id), Some(Value::String(model))) if !model.is_empty() && model.len() <= 200 => RunAsk::SetAgent { id, run_id, agent_id: agent_id.to_string(), model: Value::String(model.clone()), failed_over: v.get("failedOverFrom").filter(|f| f.is_object()).cloned() },
            _ => RunAsk::Bad { id },
        },
        "finished" => match (run_id, v.get("report").filter(|r| r.is_object())) {
            (Some(run_id), Some(report)) => RunAsk::Finished { id, run_id, report: report.clone() },
            _ => RunAsk::Bad { id },
        },
        "run-failed" => match (task_id, run_id, v.get("attempt").and_then(|n| n.as_i64()), v.get("failure").filter(|f| f.is_object())) {
            (Some(task_id), Some(run_id), Some(attempt), Some(failure)) => RunAsk::RunFailed { id, task_id, run_id, attempt, failure: failure.clone() },
            _ => RunAsk::Bad { id },
        },
        "cancel-task" => match task_id { Some(task_id) => RunAsk::CancelTask { id, task_id }, None => RunAsk::Bad { id } },
        "collect-failed" => match (run_id, task_id, v.get("runFailure").filter(|f| f.is_object()), v.get("taskFailure").filter(|f| f.is_object())) {
            (Some(run_id), Some(task_id), Some(run_failure), Some(task_failure)) => RunAsk::CollectFailed { id, run_id, task_id, run_failure: run_failure.clone(), task_failure: task_failure.clone() },
            _ => RunAsk::Bad { id },
        },
        "collected" => match (run_id, task_id, ask_id(v, "workspaceId"), v.get("headSha").and_then(|s| s.as_str()).filter(|s| !s.is_empty()), v.get("result").filter(|r| r.is_object())) {
            (Some(run_id), Some(task_id), Some(workspace_id), Some(head_sha), Some(result)) => {
                let change_set = match v.get("changeSet") {
                    Some(Value::Null) | None => Some(None),
                    Some(c) if c.is_object() => Some(Some(c.clone())),
                    _ => None,
                };
                let usage = match v.get("usage") {
                    Some(Value::Null) | None => Some(Value::Null),
                    Some(u) if u.is_object() => Some(u.clone()),
                    _ => None,
                };
                match (change_set, usage) {
                    (Some(change_set), Some(usage)) => RunAsk::Collected { id, run_id, task_id, workspace_id, head_sha: head_sha.to_string(), usage, result: result.clone(), change_set },
                    _ => RunAsk::Bad { id },
                }
            }
            _ => RunAsk::Bad { id },
        },
        "answer-live" => match (ask_id(v, "decisionId"), v.get("answer").filter(|a| a.is_object())) {
            (Some(decision_id), Some(answer)) => RunAsk::AnswerLive { id, decision_id, answer: answer.clone() },
            _ => RunAsk::Bad { id },
        },
        "answer-turn-ended" => match (ask_id(v, "decisionId"), v.get("answer").filter(|a| a.is_object())) {
            (Some(decision_id), Some(answer)) => RunAsk::AnswerTurn { id, decision_id, answer: answer.clone() },
            _ => RunAsk::Bad { id },
        },
        "answer-recovery" => match (ask_id(v, "decisionId"), v.get("answer").filter(|a| a.is_object())) {
            (Some(decision_id), Some(answer)) => RunAsk::AnswerRecovery { id, decision_id, answer: answer.clone() },
            _ => RunAsk::Bad { id },
        },
        "mcp-pending" => match (ask_id(v, "decisionId"), run_id, task_id) {
            (Some(decision_id), Some(run_id), Some(task_id)) => RunAsk::McpPending { id, decision_id, run_id, task_id },
            _ => RunAsk::Bad { id },
        },
        "chat-updated" => match ask_id(v, "chatId") {
            Some(chat_id) => RunAsk::ChatUpdated { id, chat_id },
            None => RunAsk::Bad { id },
        },
        "release-workspace" => match ask_id(v, "workspaceId") {
            Some(workspace_id) => RunAsk::ReleaseWorkspace { id, workspace_id },
            None => RunAsk::Bad { id },
        },
        _ => RunAsk::Bad { id },
    };
    Line::Run(ask)
}

fn run_ask_id(ask: &RunAsk) -> u64 {
    match ask {
        RunAsk::SaveWorkspace { id, .. } | RunAsk::StartBlocked { id, .. } | RunAsk::Begin { id, .. } | RunAsk::PrepareFailed { id, .. }
        | RunAsk::Spawned { id, .. } | RunAsk::SessionRef { id, .. } | RunAsk::OpenDecision { id, .. } | RunAsk::SessionEnded { id, .. }
        | RunAsk::StopWaiting { id, .. } | RunAsk::SetAgent { id, .. } | RunAsk::Finished { id, .. } | RunAsk::RunFailed { id, .. }
        | RunAsk::CancelTask { id, .. } | RunAsk::CollectFailed { id, .. } | RunAsk::Collected { id, .. } | RunAsk::AnswerLive { id, .. }
        | RunAsk::AnswerTurn { id, .. } | RunAsk::AnswerRecovery { id, .. } | RunAsk::McpPending { id, .. }
        | RunAsk::ChatUpdated { id, .. } | RunAsk::ReleaseWorkspace { id, .. } | RunAsk::Bad { id } => *id,
    }
}

fn zoom_factor(level: f64) -> f64 {
    1.2_f64.powf(level)
}

fn apply_zoom(win: &tauri::WebviewWindow, next: impl FnOnce(f64) -> f64) {
    static LEVEL: Mutex<f64> = Mutex::new(0.0);
    let mut level = LEVEL.lock().expect("zoom");
    *level = next(*level).clamp(-8.0, 9.0);
    let _ = win.set_zoom(zoom_factor(*level));
}

fn toggle_devtools(win: &tauri::WebviewWindow) {
    // shortcut: WebView2 cannot close devtools, so on Windows this only opens them.
    if win.is_devtools_open() { win.close_devtools(); } else { win.open_devtools(); }
}

fn show_about(app: &AppHandle) {
    let mut dlg = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Info)
        .set_title("Labeo Desk")
        .set_description(format!("Labeo Desk v{}\nHand work to AI. Keep it yours.", env!("CARGO_PKG_VERSION")))
        .set_buttons(rfd::MessageButtons::Ok);
    if let Some(win) = app.get_webview_window("main") {
        dlg = dlg.set_parent(&win);
    }
    std::thread::spawn(move || { dlg.show(); });
}

fn request_quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn apply_host(app: &AppHandle, kind: &str, script: &str) {
    if kind == "quit" { request_quit(app); return; }
    if kind == "about" { show_about(app); return; }
    let Some(win) = app.get_webview_window("main") else { return };
    match kind {
        "reload" | "force-reload" => { let _ = win.reload(); }
        "zoom-reset" => apply_zoom(&win, |_| 0.0),
        "zoom-in" => apply_zoom(&win, |level| level + 0.5),
        "zoom-out" => apply_zoom(&win, |level| level - 0.5),
        "devtools" => toggle_devtools(&win),
        "fullscreen" => { if let Ok(on) = win.is_fullscreen() { let _ = win.set_fullscreen(!on); } }
        "minimize" => { let _ = win.minimize(); }
        "toggle-maximize" => {
            if win.is_maximized().unwrap_or(false) { let _ = win.unmaximize(); } else { let _ = win.maximize(); }
        }
        "close" => { let _ = win.close(); }
        "eval" => { let _ = win.eval(script); }
        _ => {}
    }
}

fn choice_index(result: &rfd::MessageDialogResult, buttons: &[String]) -> i64 {
    match result {
        rfd::MessageDialogResult::Ok => 0,
        rfd::MessageDialogResult::Custom(text) if buttons.first() == Some(text) => 0,
        rfd::MessageDialogResult::Cancel if buttons.len() < 2 => 0,
        _ => 1,
    }
}

fn show_message(parent: Option<&tauri::WebviewWindow>, level: &str, title: &str, message: &str, detail: &str, buttons: &[String]) -> i64 {
    let body = if detail.is_empty() { message.to_string() } else { format!("{message}\n{detail}") };
    let mut dlg = rfd::MessageDialog::new()
        .set_title(title)
        .set_description(body)
        .set_level(if level == "error" { rfd::MessageLevel::Error } else { rfd::MessageLevel::Info });
    dlg = if buttons.len() >= 2 {
        dlg.set_buttons(rfd::MessageButtons::OkCancelCustom(buttons[0].clone(), buttons[1].clone()))
    } else {
        dlg.set_buttons(rfd::MessageButtons::OkCustom(buttons[0].clone()))
    };
    if let Some(win) = parent { dlg = dlg.set_parent(win); }
    choice_index(&dlg.show(), buttons)
}

fn tray_menu(app: &AppHandle, status: &str, open: &str, quit: &str) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let open = tauri::menu::MenuItem::with_id(app, "tray-open", open, true, None::<&str>)?;
    let status = tauri::menu::MenuItem::with_id(app, "tray-status", status, false, None::<&str>)?;
    let sep = tauri::menu::PredefinedMenuItem::separator(app)?;
    let quit = tauri::menu::MenuItem::with_id(app, "tray-quit", quit, true, None::<&str>)?;
    tauri::menu::Menu::with_items(app, &[&open, &status, &sep, &quit])
}

fn refresh_tray(app: &AppHandle, running: u32, status: &str, open: &str, quit: &str) {
    RUNNING.store(running, Ordering::SeqCst);
    let Some(tray) = app.try_state::<tauri::tray::TrayIcon>() else { return };
    let _ = tray.set_tooltip(Some(format!("Labeo · {status}")));
    if let Ok(menu) = tray_menu(app, status, open, quit) { let _ = tray.set_menu(Some(menu)); }
}

fn on_tray_click(app: &AppHandle) {
    raise_main(app);
    if NEED.load(Ordering::SeqCst) > 0 {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.emit("labeo:navigate", json!({ "taskId": null, "focus": "inbox" }));
        }
    }
}

fn raise_main(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else { return };
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

impl Sidecar {
    fn write_line(&self, msg: &Value) -> bool {
        let mut stdin = self.stdin.lock().expect("stdin");
        let Some(stdin) = stdin.as_mut() else { return false };
        writeln!(stdin, "{msg}").is_ok() && stdin.flush().is_ok()
    }

    fn begin(&self, channel: &str, request: &Value) -> Option<Receiver<Value>> {
        let (tx, rx) = mpsc::channel();
        let id = {
            let mut w = self.waiters.lock().expect("waiters");
            if w.dead { return None; }
            w.next += 1;
            let id = w.next;
            w.pending.insert(id, tx);
            id
        };
        if self.write_line(&json!({ "id": id, "channel": channel, "request": request })) {
            return Some(rx);
        }
        self.waiters.lock().expect("waiters").pending.remove(&id);
        None
    }

    fn resolve(&self, id: u64, reply: Value) {
        if let Some(tx) = self.waiters.lock().expect("waiters").pending.remove(&id) {
            let _ = tx.send(reply);
        }
    }

    fn is_dead(&self) -> bool { self.waiters.lock().expect("waiters").dead }

    fn fail_all(&self) {
        let pending = {
            let mut w = self.waiters.lock().expect("waiters");
            w.dead = true;
            std::mem::take(&mut w.pending)
        };
        for (_, tx) in pending { let _ = tx.send(internal_error()); }
    }

    fn shutdown(&self) {
        {
            let mut stdin = self.stdin.lock().expect("stdin");
            drop(stdin.take());
        }
        let mut slot = self.child.lock().expect("child");
        let Some(child) = slot.as_mut() else { return };
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) if start.elapsed() < Duration::from_secs(3) => std::thread::sleep(Duration::from_millis(50)),
                _ => { let _ = child.kill(); let _ = child.wait(); return; }
            }
        }
    }
}

fn open_dialog(parent: Option<&tauri::WebviewWindow>, kind: &str, extensions: &[String]) -> Vec<String> {
    let mut dlg = rfd::FileDialog::new();
    if let Some(w) = parent { dlg = dlg.set_parent(w); }
    let paths: Vec<std::path::PathBuf> = match kind {
        "pick-folder" => dlg.pick_folder().into_iter().collect(),
        "pick-files" => {
            let ext: Vec<&str> = extensions.iter().map(String::as_str).collect();
            dlg.add_filter("Images and text files", &ext).pick_files().unwrap_or_default()
        }
        _ => Vec::new(),
    };
    paths.into_iter().map(|p| p.to_string_lossy().into_owned()).collect()
}

fn read_stdout(stdout: std::process::ChildStdout, app: AppHandle, sidecar: Arc<Sidecar>) {
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        match parse_line(&line) {
            Line::Reply { id, reply } => sidecar.resolve(id, reply),
            Line::Event { channel, payload } => {
                if channel == "labeo:notifications" {
                    if let Some(n) = payload.get("tasksNeedingYou").and_then(|x| x.as_u64()) {
                        NEED.store(n as u32, Ordering::SeqCst);
                    }
                }
                if let Some(win) = app.get_webview_window("main") { let _ = win.emit(&channel, payload); }
            }
            Line::Host { kind, script } => apply_host(&app, kind, &script),
            Line::Tray { running, status, open, quit } => refresh_tray(&app, running, &status, &open, &quit),
            Line::Message { id, level, title, message, detail, buttons } => {
                let app = app.clone();
                let sidecar = Arc::clone(&sidecar);
                std::thread::spawn(move || {
                    let parent = app.get_webview_window("main");
                    let choice = show_message(parent.as_ref(), level, &title, &message, &detail, &buttons);
                    let _ = sidecar.write_line(&json!({ "id": id, "choice": choice }));
                });
            }
            Line::Dialog { id, kind, extensions } => {
                let app = app.clone();
                let sidecar = Arc::clone(&sidecar);
                std::thread::spawn(move || {
                    let parent = app.get_webview_window("main");
                    let paths = open_dialog(parent.as_ref(), &kind, &extensions);
                    let _ = sidecar.write_line(&json!({ "id": id, "paths": paths }));
                });
            }
            Line::Secret(call) => {
                let sidecar = Arc::clone(&sidecar);
                std::thread::spawn(move || {
                    let _ = sidecar.write_line(&secret_reply(&call));
                });
            }
            Line::Save { id, changes } => {
                let sidecar = Arc::clone(&sidecar);
                std::thread::spawn(move || {
                    let saved = match apply_changes(&changes) {
                        SaveResult::Saved => json!({ "id": id, "saved": true }),
                        SaveResult::Stale => json!({ "id": id, "saved": false, "stale": true }),
                        SaveResult::Failed => json!({ "id": id, "saved": false }),
                    };
                    let _ = sidecar.write_line(&saved);
                });
            }
            Line::Task(ask) => {
                let sidecar = Arc::clone(&sidecar);
                std::thread::spawn(move || {
                    let (ok, failed, value, error, notify) = run_task_ask(&ask);
                    if let Some(body) = notify { notify_outbox(&sidecar, &body); }
                    let mut line = json!({ "id": task_ask_id(&ask), "task": true, "ok": ok, "failed": failed });
                    if let Some(value) = value { line["value"] = json!(value); }
                    if let Some(error) = error { line["error"] = json!(error); }
                    let _ = sidecar.write_line(&line);
                });
            }
            Line::Run(ask) => {
                let sidecar = Arc::clone(&sidecar);
                std::thread::spawn(move || {
                    let (ok, failed, notify) = run_run_ask(&ask);
                    if let Some(body) = notify { notify_outbox(&sidecar, &body); }
                    let _ = sidecar.write_line(&json!({ "id": run_ask_id(&ask), "run": true, "ok": ok, "failed": failed }));
                });
            }
            Line::SchedReady => {
                if !STARTUP_ONCE.swap(true, Ordering::SeqCst) {
                    let sidecar = Arc::clone(&sidecar);
                    std::thread::spawn(move || {
                        if recover(&sidecar).is_err() { eprintln!("recovery failed"); }
                        arm_scheduler(sidecar);
                    });
                }
            }
            Line::SchedCheck => queue_check(&sidecar),
            Line::Update { id, install } => {
                let app = app.clone();
                let sidecar = Arc::clone(&sidecar);
                tauri::async_runtime::spawn(async move {
                    let reply = match run_update(&app, install).await {
                        Ok(version) => json!({ "id": id, "update": true, "ok": true, "version": version }),
                        Err(error) => json!({ "id": id, "update": true, "ok": false, "error": error }),
                    };
                    let _ = sidecar.write_line(&reply);
                });
            }
            Line::Unknown => eprintln!("sidecar: unknown line"),
        }
    }
    sidecar.fail_all();
}

fn data_scope() -> &'static str {
    if cfg!(debug_assertions) { "Labeo-Tauri-Dev" } else { "Labeo-Tauri" }
}

fn resolve_data_root(explicit: Option<std::ffi::OsString>, local: Option<std::ffi::OsString>) -> Option<std::path::PathBuf> {
    if let Some(root) = explicit.filter(|s| !s.is_empty()) {
        return Some(root.into());
    }
    let local = local.filter(|s| !s.is_empty())?;
    Some(std::path::PathBuf::from(local).join(data_scope()))
}

fn backup_stamp() -> String {
    #[repr(C)]
    struct SysTime { y: u16, m: u16, w: u16, d: u16, h: u16, min: u16, s: u16, ms: u16 }
    extern "system" {
        fn GetLocalTime(t: *mut SysTime);
    }
    let mut t = SysTime { y: 0, m: 0, w: 0, d: 0, h: 0, min: 0, s: 0, ms: 0 };
    unsafe { GetLocalTime(&mut t) };
    format!("labeo-{:04}{:02}{:02}-{:02}{:02}{:02}.db", t.y, t.m, t.d, t.h, t.min, t.s)
}

fn remove_partials(dir: &std::path::Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for ent in rd.flatten() {
        if ent.file_name().to_string_lossy().starts_with("labeo.tmp") {
            let _ = std::fs::remove_file(ent.path());
        }
    }
}

fn prune_backups(dir: &std::path::Path) -> Result<(), String> {
    remove_partials(dir);
    let mut names = Vec::new();
    for ent in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let name = ent.map_err(|e| e.to_string())?.file_name();
        let text = name.to_string_lossy();
        if text.starts_with("labeo-") && text.ends_with(".db") {
            names.push(name);
        }
    }
    names.sort();
    if names.len() > 5 {
        for name in &names[..names.len() - 5] {
            std::fs::remove_file(dir.join(name)).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn file_suffix(path: &std::path::Path, extra: &str) -> std::path::PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(extra);
    os.into()
}

fn set_readonly(path: &std::path::Path, readonly: bool) -> Result<(), String> {
    let mut perms = std::fs::metadata(path).map_err(|e| e.to_string())?.permissions();
    perms.set_readonly(readonly);
    std::fs::set_permissions(path, perms).map_err(|e| e.to_string())
}

// Holds -shm read-only so a SQLite reader cannot stamp it, then clears that flag.
struct ShmHold { path: std::path::PathBuf }

impl Drop for ShmHold {
    fn drop(&mut self) {
        let _ = set_readonly(&self.path, false);
    }
}

fn backup_db(db: &std::path::Path) -> Result<(), String> {
    // A crash mid-backup leaves -shm read-only; clear that before this attempt.
    let shm_now = file_suffix(db, "-shm");
    if shm_now.is_file() && std::fs::metadata(&shm_now).is_ok_and(|m| m.permissions().readonly()) {
        set_readonly(&shm_now, false)?;
    }
    let dir = db.parent().ok_or("no data directory")?.join("backups");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    remove_partials(&dir);
    let wal = file_suffix(db, "-wal");
    let shm = file_suffix(db, "-shm");
    let had_wal = wal.is_file();
    let had_shm = shm.is_file();
    let hold = if had_shm {
        set_readonly(&shm, true)?;
        Some(ShmHold { path: shm.clone() })
    } else {
        None
    };
    let tmp = dir.join("labeo.tmp");
    let run = (|| -> Result<(), String> {
        // Read-only: a normal close checkpoints WAL and would rewrite labeo.db.
        let src = rusqlite::Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
        src.backup(rusqlite::MAIN_DB, &tmp, None).map_err(|e| e.to_string())?;
        drop(src);
        let copy = rusqlite::Connection::open_with_flags(&tmp, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
        let status: String = copy.query_row("PRAGMA quick_check", [], |row| row.get(0)).map_err(|e| e.to_string())?;
        drop(copy);
        if status != "ok" { return Err(format!("quick_check {status}")); }
        // shortcut: one backup per second; a second launch in that second skips the new file.
        std::fs::rename(&tmp, dir.join(backup_stamp())).map_err(|e| e.to_string())?;
        prune_backups(&dir)?;
        Ok(())
    })();
    drop(hold);
    if !had_wal { let _ = std::fs::remove_file(&wal); }
    if !had_shm { let _ = std::fs::remove_file(&shm); }
    if run.is_err() { remove_partials(&dir); }
    run
}

fn b64_decode(s: &str) -> Option<Vec<u8>> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let s = s.as_bytes();
    if s.is_empty() || s.len() % 4 != 0 { return None; }
    let mut out = Vec::new();
    for chunk in s.chunks(4) {
        let (a, b, c, d) = (chunk[0], chunk[1], chunk[2], chunk[3]);
        if c == b'=' && d != b'=' { return None; }
        let (av, bv) = (val(a)?, val(b)?);
        let cv = if c == b'=' { 0 } else { val(c)? };
        let dv = if d == b'=' { 0 } else { val(d)? };
        out.push((av << 2) | (bv >> 4));
        if c != b'=' { out.push((bv << 4) | (cv >> 2)); }
        if d != b'=' { out.push((cv << 6) | dv); }
    }
    Some(out)
}

fn decode_data_key(stored: &str) -> Option<[u8; 32]> {
    let bytes = b64_decode(stored)?;
    if bytes.len() != 32 { return None; }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Some(key)
}

fn fill_random(buf: &mut [u8]) -> bool {
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(alg: *mut core::ffi::c_void, buf: *mut u8, len: u32, flags: u32) -> i32;
    }
    unsafe { BCryptGenRandom(std::ptr::null_mut(), buf.as_mut_ptr(), buf.len() as u32, 2) == 0 }
}

fn seal_with_nonce(key: &[u8; 32], nonce: &[u8; 12], plain: &str) -> Result<Vec<u8>, ()> {
    use aes_gcm::aead::Aead;
    use aes_gcm::aead::generic_array::GenericArray;
    use aes_gcm::{Aes256Gcm, KeyInit};
    let cipher = Aes256Gcm::new(GenericArray::from_slice(key));
    let mut out = cipher.encrypt(GenericArray::from_slice(nonce), plain.as_bytes()).map_err(|_| ())?;
    if out.len() < 16 { return Err(()); }
    let tag = out.split_off(out.len() - 16);
    let mut blob = Vec::with_capacity(28 + out.len());
    blob.extend_from_slice(nonce);
    blob.extend_from_slice(&tag);
    blob.extend_from_slice(&out);
    Ok(blob)
}

fn seal(key: &[u8; 32], plain: &str) -> Result<Vec<u8>, ()> {
    let mut nonce = [0u8; 12];
    if !fill_random(&mut nonce) { return Err(()); }
    seal_with_nonce(key, &nonce, plain)
}

fn open_blob(key: &[u8; 32], blob: &[u8]) -> Option<String> {
    use aes_gcm::aead::Aead;
    use aes_gcm::aead::generic_array::GenericArray;
    use aes_gcm::{Aes256Gcm, KeyInit};
    if blob.len() < 28 { return None; }
    let cipher = Aes256Gcm::new(GenericArray::from_slice(key));
    let mut combined = Vec::with_capacity(blob.len() - 12);
    combined.extend_from_slice(&blob[28..]);
    combined.extend_from_slice(&blob[12..28]);
    let plain = cipher.decrypt(GenericArray::from_slice(&blob[..12]), combined.as_slice()).ok()?;
    String::from_utf8(plain).ok()
}

fn data_key() -> Option<[u8; 32]> {
    let entry = keyring::Entry::new(data_scope(), "data-key").ok()?;
    // Missing or the wrong length stays as it is: never create or replace the key.
    decode_data_key(&entry.get_password().ok()?)
}

fn open_secret_db(root: &std::path::Path, read_only: bool) -> Result<rusqlite::Connection, ()> {
    let flags = if read_only { rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY } else { rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE };
    let conn = rusqlite::Connection::open_with_flags(root.join("data").join("labeo.db"), flags).map_err(|_| ())?;
    conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(|_| ())?;
    Ok(conn)
}

/// First launch: the sidecar creates `data/labeo.db` after commands can already run. Wait only while that file is missing.
fn open_secret_db_ready(root: &std::path::Path, read_only: bool) -> Result<rusqlite::Connection, ()> {
    let db = root.join("data").join("labeo.db");
    let started = Instant::now();
    loop {
        match open_secret_db(root, read_only) {
            Ok(conn) => return Ok(conn),
            // The file can appear between the failed open and this check; try once more before giving up.
            Err(()) if db.is_file() => return open_secret_db(root, read_only),
            Err(()) if started.elapsed() >= Duration::from_secs(5) => return Err(()),
            Err(()) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

fn ss_put(conn: &rusqlite::Connection, secret_ref: &str, label: &str, plain: &str, created: &str, key: &[u8; 32]) -> Result<(), ()> {
    let blob = seal(key, plain)?;
    conn.execute("INSERT INTO secrets (ref, label, blob, created_at) VALUES (?1, ?2, ?3, ?4)", (secret_ref, label, blob, created)).map_err(|_| ()).map(|_| ())
}

fn ss_reveal(conn: &rusqlite::Connection, secret_ref: &str, key: &[u8; 32]) -> Option<String> {
    let blob: Vec<u8> = conn.query_row("SELECT blob FROM secrets WHERE ref = ?1", [secret_ref], |row| row.get(0)).ok()?;
    open_blob(key, &blob)
}

fn ss_remove(conn: &rusqlite::Connection, secret_ref: &str) -> Result<(), ()> {
    conn.execute("DELETE FROM secrets WHERE ref = ?1", [secret_ref]).map_err(|_| ()).map(|_| ())
}

fn put_secret(secret_ref: &str, label: &str, value: &str, created: &str) -> bool {
    if secret_ref.starts_with("ss:") {
        let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { eprintln!("secret: put failed"); return false };
        let Some(key) = data_key() else { eprintln!("secret: put failed"); return false };
        let Ok(conn) = open_secret_db(&root, false) else { eprintln!("secret: put failed"); return false };
        ss_put(&conn, secret_ref, label, value, created, &key).is_ok() || { eprintln!("secret: put failed"); false }
    } else if secret_ref.starts_with("cm:") {
        let Ok(entry) = keyring::Entry::new("Labeo", secret_ref) else { eprintln!("secret: put failed"); return false };
        entry.set_password(value).is_ok() || { eprintln!("secret: put failed"); false }
    } else {
        eprintln!("secret: put failed");
        false
    }
}

fn reveal_secret(secret_ref: &str) -> Option<String> {
    if secret_ref.starts_with("ss:") {
        let root = DATA_ROOT.lock().ok().and_then(|g| g.clone())?;
        let key = data_key()?;
        let conn = open_secret_db(&root, true).ok()?;
        ss_reveal(&conn, secret_ref, &key)
    } else if secret_ref.starts_with("cm:") {
        let entry = keyring::Entry::new("Labeo", secret_ref).ok()?;
        entry.get_password().ok()
    } else {
        None
    }
}

fn remove_secret(secret_ref: &str) -> bool {
    if secret_ref.starts_with("ss:") {
        let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { eprintln!("secret: remove failed"); return false };
        let Ok(conn) = open_secret_db(&root, false) else { eprintln!("secret: remove failed"); return false };
        ss_remove(&conn, secret_ref).is_ok() || { eprintln!("secret: remove failed"); false }
    } else if secret_ref.starts_with("cm:") {
        let Ok(entry) = keyring::Entry::new("Labeo", secret_ref) else { eprintln!("secret: remove failed"); return false };
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => true,
            Err(_) => { eprintln!("secret: remove failed"); false }
        }
    } else {
        true
    }
}

fn saved_bool(n: Result<usize, rusqlite::Error>) -> Result<(), ()> {
    n.map_err(|_| ()).and_then(|n| if n == 1 { Ok(()) } else { Err(()) })
}

fn write_gate() -> std::sync::MutexGuard<'static, ()> {
    WRITE_GATE.lock().unwrap_or_else(|e| e.into_inner())
}

enum SaveErr { Stale, Bad }

enum SaveResult { Saved, Stale, Failed }

fn save_failed() -> SaveResult {
    eprintln!("save: failed");
    SaveResult::Failed
}

fn miss<T>(r: Result<T, ()>) -> Result<T, SaveErr> { r.map_err(|_| SaveErr::Bad) }

fn field_str<'a>(v: &'a Value, key: &str) -> Result<&'a str, ()> {
    v.get(key).and_then(|x| x.as_str()).ok_or(())
}

fn nested_str<'a>(v: &'a Value, a: &str, b: &str) -> Result<&'a str, ()> {
    v.get(a).and_then(|x| x.get(b)).and_then(|x| x.as_str()).ok_or(())
}

fn expected_revision(v: &Value) -> Result<Option<i64>, ()> {
    match v.get("expectedRevision") {
        Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n.as_i64().map(Some).ok_or(()),
        _ => Err(()),
    }
}

fn exec_update(tx: &rusqlite::Transaction, sql: &str, params: impl rusqlite::Params, table: &str, id: &str, expected: i64) -> Result<(), SaveErr> {
    match tx.execute(sql, params) {
        Ok(1) => Ok(()),
        Ok(0) => match tx.query_row(&format!("SELECT revision FROM {table} WHERE id = ?1"), [id], |row| row.get::<_, i64>(0)) {
            Ok(cur) if cur != expected => Err(SaveErr::Stale),
            _ => Err(SaveErr::Bad),
        },
        _ => Err(SaveErr::Bad),
    }
}

fn put_change(tx: &rusqlite::Transaction, change: &Value) -> Result<(), SaveErr> {
    let table = miss(field_str(change, "table"))?;
    let id = miss(field_str(change, "id"))?;
    let entity = change.get("entity").filter(|v| v.is_object()).ok_or(SaveErr::Bad)?;
    let doc = serde_json::to_string(entity).map_err(|_| SaveErr::Bad)?;
    let expected = miss(expected_revision(change))?;
    match (table, expected) {
        ("tasks", None) => miss(saved_bool(tx.execute("INSERT INTO tasks (id, revision, doc, project_id, status) VALUES (?1, 1, ?2, ?3, ?4)", (id, &doc, miss(field_str(entity, "projectId"))?, miss(nested_str(entity, "state", "status"))?)))),
        ("tasks", Some(rev)) => exec_update(tx, "UPDATE tasks SET revision = revision + 1, doc = ?1, project_id = ?2, status = ?3 WHERE id = ?4 AND revision = ?5", (&doc, miss(field_str(entity, "projectId"))?, miss(nested_str(entity, "state", "status"))?, id, rev), "tasks", id, rev),
        ("runs", None) => miss(saved_bool(tx.execute("INSERT INTO runs (id, revision, doc, task_id, status) VALUES (?1, 1, ?2, ?3, ?4)", (id, &doc, miss(field_str(entity, "taskId"))?, miss(nested_str(entity, "state", "status"))?)))),
        ("runs", Some(rev)) => exec_update(tx, "UPDATE runs SET revision = revision + 1, doc = ?1, task_id = ?2, status = ?3 WHERE id = ?4 AND revision = ?5", (&doc, miss(field_str(entity, "taskId"))?, miss(nested_str(entity, "state", "status"))?, id, rev), "runs", id, rev),
        ("decisions", None) => miss(saved_bool(tx.execute("INSERT INTO decisions (id, revision, doc, state) VALUES (?1, 1, ?2, ?3)", (id, &doc, miss(nested_str(entity, "status", "state"))?)))),
        ("decisions", Some(rev)) => exec_update(tx, "UPDATE decisions SET revision = revision + 1, doc = ?1, state = ?2 WHERE id = ?3 AND revision = ?4", (&doc, miss(nested_str(entity, "status", "state"))?, id, rev), "decisions", id, rev),
        ("explanations", None) => miss(saved_bool(tx.execute("INSERT INTO explanations (id, revision, doc, task_id) VALUES (?1, 1, ?2, ?3)", (id, &doc, miss(field_str(entity, "taskId"))?)))),
        ("explanations", Some(rev)) => exec_update(tx, "UPDATE explanations SET revision = revision + 1, doc = ?1, task_id = ?2 WHERE id = ?3 AND revision = ?4", (&doc, miss(field_str(entity, "taskId"))?, id, rev), "explanations", id, rev),
        ("workspaces" | "change_sets", None) => miss(saved_bool(tx.execute(&format!("INSERT INTO {table} (id, revision, doc) VALUES (?1, 1, ?2)"), (id, &doc)))),
        ("workspaces" | "change_sets", Some(rev)) => exec_update(tx, &format!("UPDATE {table} SET revision = revision + 1, doc = ?1 WHERE id = ?2 AND revision = ?3"), (&doc, id, rev), table, id, rev),
        _ => Err(SaveErr::Bad),
    }
}

fn remove_change(tx: &rusqlite::Transaction, change: &Value) -> Result<(), SaveErr> {
    let table = miss(field_str(change, "table"))?;
    let id = miss(field_str(change, "id"))?;
    let sql = match table {
        "tasks" => "DELETE FROM tasks WHERE id = ?1",
        "runs" => "DELETE FROM runs WHERE id = ?1",
        "workspaces" => "DELETE FROM workspaces WHERE id = ?1",
        "change_sets" => "DELETE FROM change_sets WHERE id = ?1",
        "decisions" => "DELETE FROM decisions WHERE id = ?1",
        "explanations" => "DELETE FROM explanations WHERE id = ?1",
        _ => return Err(SaveErr::Bad),
    };
    tx.execute(sql, [id]).map_err(|_| SaveErr::Bad).map(|_| ())
}

fn event_change(tx: &rusqlite::Transaction, change: &Value) -> Result<(), SaveErr> {
    let id = miss(field_str(change, "id"))?;
    let at = miss(field_str(change, "at"))?;
    let event = change.get("event").filter(|v| v.is_object()).ok_or(SaveErr::Bad)?;
    let kind = miss(field_str(event, "type"))?;
    let text = serde_json::to_string(event).map_err(|_| SaveErr::Bad)?;
    miss(saved_bool(tx.execute("INSERT INTO outbox (id, at, type, event) VALUES (?1, ?2, ?3, ?4)", (id, at, kind, text))))
}

fn apply_change(tx: &rusqlite::Transaction, change: &Value) -> Result<(), SaveErr> {
    match change.get("kind").and_then(|k| k.as_str()) {
        Some("put") => put_change(tx, change),
        Some("remove") => remove_change(tx, change),
        Some("event") => event_change(tx, change),
        _ => Err(SaveErr::Bad),
    }
}

/// One `BEGIN IMMEDIATE` transaction, in list order. Any failure rolls the whole list back.
/// A revision that no longer matches is `Stale` (no log); Node reads that write again once.
fn apply_changes(changes: &Value) -> SaveResult {
    let _gate = write_gate();
    let Some(list) = changes.as_array() else { return save_failed(); };
    let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { return save_failed(); };
    let Ok(mut conn) = open_secret_db(&root, false) else { return save_failed(); };
    if conn.execute_batch("PRAGMA foreign_keys = ON").is_err() { return save_failed(); }
    let Ok(tx) = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate) else { return save_failed(); };
    for change in list {
        match apply_change(&tx, change) {
            Ok(()) => {}
            Err(SaveErr::Stale) => return SaveResult::Stale,
            Err(SaveErr::Bad) => return save_failed(),
        }
    }
    if tx.commit().is_ok() { SaveResult::Saved } else { save_failed() }
}

fn append_project_added(tx: &rusqlite::Transaction, project_id: &str) -> Result<(), ()> {
    let id = uuid_v4()?;
    let at = js_now();
    let event = format!("{{\"type\":\"project.added\",\"projectId\":{}}}", serde_json::to_string(project_id).map_err(|_| ())?);
    saved_bool(tx.execute("INSERT INTO outbox (id, at, type, event) VALUES (?1, ?2, 'project.added', ?3)", (id, at, event)))
}

fn secret_reply(call: &SecretCall) -> Value {
    match call {
        SecretCall::Bad { id } => json!({ "id": id, "ok": false, "value": null }),
        SecretCall::Put { id, secret_ref, label, value, created } => json!({ "id": id, "ok": put_secret(secret_ref, label, value, created), "value": null }),
        SecretCall::Reveal { id, secret_ref } => json!({ "id": id, "ok": true, "value": reveal_secret(secret_ref) }),
        SecretCall::Remove { id, secret_ref } => json!({ "id": id, "ok": remove_secret(secret_ref), "value": null }),
    }
}

fn backup_if_db(root: &std::path::Path) -> Result<(), String> {
    let db = root.join("data").join("labeo.db");
    if !db.is_file() { return Ok(()); }
    backup_db(&db)
}

fn spawn_sidecar(app: AppHandle) -> Arc<Sidecar> {
    let root = resolve_data_root(std::env::var_os("LABEO_DATA_ROOT"), std::env::var_os("LOCALAPPDATA"));
    if let Some(root) = &root {
        if let Err(e) = backup_if_db(root) {
            eprintln!("backup: {}", e.replace('\n', " "));
        }
    }
    *DATA_ROOT.lock().expect("data root") = root.clone();
    let sidecar = Arc::new(Sidecar {
        stdin: Mutex::new(None),
        child: Mutex::new(None),
        waiters: Mutex::new(Waiters { dead: false, next: 0, pending: HashMap::new() }),
    });
    // Debug builds use the repo. Release builds use the bundled resources, which keep the repo layout
    // (out/sidecar, build/bin, node_modules) so the sidecar's `../..` is that directory.
    let Some(repo) = sidecar_home(&app) else {
        append_sidecar_log(root.as_deref(), "resource directory is missing");
        sidecar.fail_all();
        return sidecar;
    };
    let script = repo.join("out").join("sidecar").join("index.js");
    let mut cmd = Command::new("node");
    cmd.arg(&script)
        .current_dir(&repo)
        .env("LABEO_VERSION", env!("CARGO_PKG_VERSION"))
        .env("LABEO_KEYRING_SERVICE", data_scope())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(root) = &root {
        cmd.env("LABEO_DATA_ROOT", root);
    }
    if cfg!(debug_assertions) {
        cmd.env("LABEO_DEV_MENU", "1");
    } else {
        cmd.env("LABEO_PACKAGED", "1");
        match std::env::current_exe() {
            Ok(exe) => { cmd.env("LABEO_EXE", exe); }
            Err(e) => append_sidecar_log(root.as_deref(), &format!("current exe: {e}")),
        }
        // node.exe is a console program; without this the installed app opens a black window.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
    }
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            append_sidecar_log(root.as_deref(), &format!("failed to start: {e}"));
            sidecar.fail_all();
            return sidecar;
        }
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    *sidecar.stdin.lock().expect("stdin") = child.stdin.take();
    *sidecar.child.lock().expect("child") = Some(child);
    if let Some(stderr) = stderr {
        let sidecar = Arc::clone(&sidecar);
        let log_root = root.clone();
        std::thread::spawn(move || read_stderr(stderr, log_root, sidecar));
    }
    if let Some(stdout) = stdout {
        let sidecar = Arc::clone(&sidecar);
        std::thread::spawn(move || read_stdout(stdout, app, sidecar));
    } else {
        sidecar.fail_all();
    }
    sidecar
}

fn append_sidecar_log(root: Option<&std::path::Path>, line: &str) {
    eprintln!("sidecar: {line}");
    let Some(root) = root else { return };
    let dir = root.join("logs");
    if std::fs::create_dir_all(&dir).is_err() { return; }
    let day = js_now();
    let path = dir.join(format!("labeo-{}.log", &day[..10]));
    let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) else { return };
    let _ = writeln!(file, "sidecar: {line}");
}

fn read_stderr(stderr: std::process::ChildStderr, root: Option<std::path::PathBuf>, sidecar: Arc<Sidecar>) {
    for line in BufReader::new(stderr).lines() {
        match line {
            Ok(line) => append_sidecar_log(root.as_deref(), &line),
            Err(e) => {
                append_sidecar_log(root.as_deref(), &format!("stderr: {e}"));
                break;
            }
        }
    }
    if let Some(code) = sidecar_exit_code(&sidecar) {
        append_sidecar_log(root.as_deref(), &format!("exit {code}"));
    }
}

fn sidecar_exit_code(sidecar: &Sidecar) -> Option<String> {
    let start = Instant::now();
    loop {
        let mut slot = sidecar.child.lock().expect("child");
        let Some(child) = slot.as_mut() else { return None };
        match child.try_wait() {
            Ok(Some(status)) => return Some(status.code().map(|c| c.to_string()).unwrap_or_else(|| "none".into())),
            Ok(None) if start.elapsed() < Duration::from_millis(500) => {
                drop(slot);
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => return None,
        }
    }
}

fn normalize_project(mut doc: Value) -> Result<Value, ()> {
    let obj = doc.as_object_mut().ok_or(())?;
    if !obj.get("hasGit").is_some_and(|v| v.is_boolean()) {
        obj.insert("hasGit".to_string(), json!(true));
    }
    Ok(doc)
}

fn rows_of(conn: &rusqlite::Connection, sql: &str) -> Result<Vec<Value>, ()> {
    let mut stmt = conn.prepare(sql).map_err(|_| ())?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|_| ())?;
    rows.map(|row| serde_json::from_str(&row.map_err(|_| ())?).map_err(|_| ())).collect()
}

fn read_channel(channel: &str) -> Result<Value, ()> {
    let root = DATA_ROOT.lock().ok().and_then(|g| g.clone()).ok_or(())?;
    let conn = open_secret_db_ready(&root, true)?;
    let docs = match channel {
        "projects:list" => rows_of(&conn, "SELECT doc FROM projects ORDER BY json_extract(doc, '$.createdAt'), id")?,
        _ => return Err(()),
    };
    drop(conn);
    let rows = match channel {
        "projects:list" => docs.into_iter().map(normalize_project).collect::<Result<Vec<_>, _>>()?,
        _ => return Err(()),
    };
    Ok(Value::Array(rows))
}

fn utf16_len(s: &str) -> usize { s.encode_utf16().count() }
fn no_nul(s: &str) -> bool { !s.contains('\0') }
fn is_id(s: &str) -> bool { let n = utf16_len(s); (1..=100).contains(&n) && no_nul(s) }
fn is_text(s: &str, max: usize) -> bool { utf16_len(s) <= max && no_nul(s) }
fn is_win_path(s: &str) -> bool {
    if !no_nul(s) { return false; }
    let units = utf16_len(s);
    if units > 32_767 { return false; }
    // zod min: between min and min*2 UTF-16 units, the length is code points.
    let len = if (3..6).contains(&units) { s.chars().count() } else { units };
    len >= 3
}

fn norm_path(p: &str) -> String { p.replace('/', "\\").trim_end_matches('\\').to_lowercase() }

fn base_name(p: &str) -> String {
    let trimmed = p.trim_end_matches(['\\', '/']);
    trimmed.rsplit(['\\', '/']).next().filter(|s| !s.is_empty()).unwrap_or(p).to_string()
}

fn empty_obj(v: &Value) -> bool { v.as_object().is_some_and(|m| m.is_empty()) }

fn ok_value(value: Value) -> Value { json!({ "ok": true, "value": value }) }

fn with_settings<T>(write: bool, f: impl FnOnce(&rusqlite::Connection) -> Result<T, ()>) -> Result<T, ()> {
    let root = DATA_ROOT.lock().ok().and_then(|g| g.clone()).ok_or(())?;
    let conn = open_secret_db(&root, !write)?;
    f(&conn)
}

fn setting_doc(conn: &rusqlite::Connection, key: &str) -> Result<Option<String>, ()> {
    conn.query_row("SELECT doc FROM settings WHERE key = ?1", [key], |row| row.get(0)).map(Some).or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        _ => Err(()),
    })
}

fn upsert_setting(conn: &rusqlite::Connection, key: &str, doc: &str) -> Result<(), ()> {
    conn.execute("INSERT INTO settings (key, doc) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc", (key, doc)).map(|_| ()).map_err(|_| ())
}

fn default_prefs() -> Value {
    json!({ "theme": "dark", "chatWidth": 380, "chatHidden": false, "lastProjectId": null, "autoApprovePermissions": false })
}

fn ui_prefs(conn: &rusqlite::Connection) -> Result<Value, ()> {
    let Some(doc) = setting_doc(conn, "ui-prefs")? else { return Ok(default_prefs()) };
    let stored: Value = serde_json::from_str(&doc).map_err(|_| ())?;
    let stored = stored.as_object().ok_or(())?;
    let mut out = default_prefs();
    let obj = out.as_object_mut().ok_or(())?;
    for key in ["theme", "chatWidth", "chatHidden", "lastProjectId", "lastModelByAgent", "lastEffortByAgent", "implementationAgent", "openFoldersByProject", "openProjectIds", "autoApprovePermissions"] {
        if let Some(v) = stored.get(key) { obj.insert(key.to_string(), v.clone()); }
    }
    Ok(out)
}

fn nullable_id(v: &Value) -> bool { v.is_null() || v.as_str().is_some_and(is_id) }

fn id_text_record(v: &Value) -> bool {
    v.as_object().is_some_and(|m| m.iter().all(|(k, val)| is_id(k) && (val.is_null() || val.as_str().is_some_and(|s| is_text(s, 100)))))
}

fn folder_map(v: &Value) -> bool {
    let Some(m) = v.as_object() else { return false };
    m.iter().all(|(k, entry)| {
        let Some(e) = entry.as_object() else { return false };
        let active_ok = match e.get("active") {
            Some(Value::Null) => true,
            Some(Value::String(s)) => is_text(s, 240),
            _ => false,
        };
        is_id(k) && e.len() == 2 && active_ok
            && e.get("paths").and_then(|p| p.as_array()).is_some_and(|paths| paths.len() <= 20 && paths.iter().all(|p| p.as_str().is_some_and(|s| is_text(s, 240))))
    })
}

fn validate_prefs(v: &Value) -> Option<Value> {
    let obj = v.as_object()?;
    let allowed = ["theme", "chatWidth", "chatHidden", "lastProjectId", "lastModelByAgent", "lastEffortByAgent", "implementationAgent", "openFoldersByProject", "openProjectIds", "autoApprovePermissions"];
    if obj.keys().any(|k| !allowed.contains(&k.as_str())) { return None; }
    if !matches!(obj.get("theme").and_then(|t| t.as_str()), Some("dark" | "light" | "system")) { return None; }
    if !obj.get("chatWidth").and_then(|n| n.as_i64()).is_some_and(|n| (320..=4000).contains(&n)) { return None; }
    if !obj.get("chatHidden").is_some_and(|b| b.is_boolean()) { return None; }
    if !obj.get("lastProjectId").is_some_and(nullable_id) { return None; }
    if obj.get("lastModelByAgent").is_some_and(|v| !id_text_record(v)) { return None; }
    if obj.get("lastEffortByAgent").is_some_and(|v| !id_text_record(v)) { return None; }
    if obj.get("implementationAgent").is_some_and(|v| !nullable_id(v)) { return None; }
    if obj.get("openFoldersByProject").is_some_and(|v| !folder_map(v)) { return None; }
    if obj.get("openProjectIds").is_some_and(|v| !v.as_array().is_some_and(|a| a.len() <= 40 && a.iter().all(|id| id.as_str().is_some_and(is_id)))) { return None; }
    if obj.get("autoApprovePermissions").is_some_and(|v| !v.is_boolean()) { return None; }
    Some(v.clone())
}

fn loose_ids(conn: &rusqlite::Connection) -> Result<Vec<String>, ()> {
    let mut stmt = conn.prepare("SELECT id FROM projects WHERE json_extract(doc, '$.loose') = 1").map_err(|_| ())?;
    let ids = stmt.query_map([], |row| row.get(0)).map_err(|_| ())?.collect::<Result<Vec<String>, _>>().map_err(|_| ());
    ids
}

fn loose_roots(conn: &rusqlite::Connection) -> Result<Vec<String>, ()> {
    let mut stmt = conn.prepare("SELECT doc FROM projects WHERE json_extract(doc, '$.loose') = 1").map_err(|_| ())?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|_| ())?;
    let mut out = Vec::new();
    for row in rows {
        let doc: Value = serde_json::from_str(&row.map_err(|_| ())?).map_err(|_| ())?;
        let root = doc.get("repoRoot").and_then(|r| r.as_str()).ok_or(())?;
        out.push(norm_path(root));
    }
    Ok(out)
}

fn save_prefs(conn: &rusqlite::Connection, mut prefs: Value) -> Result<(), ()> {
    let loose = loose_ids(conn)?;
    if !loose.is_empty() {
        let obj = prefs.as_object_mut().ok_or(())?;
        if obj.get("lastProjectId").and_then(|v| v.as_str()).is_some_and(|id| loose.iter().any(|x| x == id)) {
            obj.insert("lastProjectId".to_string(), Value::Null);
        }
        if let Some(ids) = obj.get("openProjectIds").cloned() {
            let kept = ids.as_array().ok_or(())?.iter().filter(|id| id.as_str().is_some_and(|s| !loose.iter().any(|x| x == s))).cloned().collect();
            obj.insert("openProjectIds".to_string(), Value::Array(kept));
        }
    }
    upsert_setting(conn, "ui-prefs", &serde_json::to_string(&prefs).map_err(|_| ())?)
}

fn read_recent(conn: &rusqlite::Connection) -> Result<Vec<String>, ()> {
    let Some(doc) = setting_doc(conn, "recent-folders")? else { return Ok(Vec::new()) };
    let Ok(v) = serde_json::from_str::<Value>(&doc) else { return Ok(Vec::new()) };
    let Some(arr) = v.as_array() else { return Ok(Vec::new()) };
    Ok(arr.iter().filter_map(|x| x.as_str()).filter(|s| !s.is_empty()).take(10).map(str::to_string).collect())
}

fn notification_record(doc: String, read_at: Option<String>) -> Result<Value, ()> {
    let mut doc: Value = serde_json::from_str(&doc).map_err(|_| ())?;
    let obj = doc.as_object_mut().ok_or(())?;
    obj.remove("actions");
    obj.remove("toast");
    obj.insert("readAt".into(), read_at.map_or(Value::Null, Value::String));
    Ok(doc)
}

fn notification_list(conn: &rusqlite::Connection) -> Result<Value, ()> {
    let mut stmt = conn.prepare("SELECT doc, read_at FROM notifications ORDER BY created_at DESC, rowid DESC LIMIT 200").map_err(|_| ())?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))).map_err(|_| ())?;
    let mut out = Vec::new();
    for row in rows { let (doc, read_at) = row.map_err(|_| ())?; out.push(notification_record(doc, read_at)?); }
    Ok(Value::Array(out))
}

fn notification_counts(conn: &rusqlite::Connection) -> Result<Value, ()> {
    let mut stmt = conn.prepare("SELECT task_id, COUNT(*) FROM notifications WHERE read_at IS NULL GROUP BY task_id").map_err(|_| ())?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))).map_err(|_| ())?;
    let mut unread_by_task = serde_json::Map::new();
    let mut unread = 0i64;
    for row in rows {
        let (task, n) = row.map_err(|_| ())?;
        unread += n;
        unread_by_task.insert(task, json!(n));
    }
    let mut open = conn.prepare("SELECT doc FROM decisions WHERE state = 'open'").map_err(|_| ())?;
    let docs = open.query_map([], |row| row.get::<_, String>(0)).map_err(|_| ())?;
    let mut tasks = std::collections::HashSet::new();
    for doc in docs {
        let doc: Value = serde_json::from_str(&doc.map_err(|_| ())?).map_err(|_| ())?;
        tasks.insert(doc.get("taskId").and_then(|v| v.as_str()).ok_or(())?.to_string());
    }
    Ok(json!({ "unread": unread, "unreadByTask": unread_by_task, "tasksNeedingYou": tasks.len() }))
}

fn recent_list(conn: &rusqlite::Connection) -> Result<Value, ()> {
    let paths = read_recent(conn)?;
    let loose = loose_roots(conn)?;
    let shown: Vec<String> = if loose.is_empty() { paths } else { paths.into_iter().filter(|p| !loose.iter().any(|r| r == &norm_path(p))).collect() };
    Ok(Value::Array(shown.into_iter().map(|path| json!({
        "path": path,
        "label": base_name(&path),
        "exists": std::fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(false),
    })).collect()))
}

fn record_recent(conn: &rusqlite::Connection, path: &str) -> Result<(), ()> {
    if loose_roots(conn)?.iter().any(|r| r == &norm_path(path)) { return Ok(()) }
    let mut next = vec![path.to_string()];
    for old in read_recent(conn)? {
        if norm_path(&old) != norm_path(path) { next.push(old); }
        if next.len() == 10 { break; }
    }
    upsert_setting(conn, "recent-folders", &serde_json::to_string(&next).map_err(|_| ())?)
}

fn clear_recent(conn: &rusqlite::Connection) -> Result<(), ()> { upsert_setting(conn, "recent-folders", "[]") }

fn write_result(value: Result<Value, ()>) -> Option<Value> {
    Some(match value {
        Ok(v) => ok_value(v),
        Err(()) => internal_error(),
    })
}

fn resolve_dir(path: &str) -> Option<String> {
    let canon = std::fs::canonicalize(path).ok()?;
    if !canon.is_dir() { return None; }
    let text = canon.to_string_lossy();
    Some(if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text.into_owned()
    })
}

fn js_iso(ms: u64) -> String {
    let secs = ms / 1000;
    let millis = ms % 1000;
    let days = (secs / 86_400) as i64;
    let tod = secs % 86_400;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{millis:03}Z", tod / 3600, (tod % 3600) / 60, tod % 60)
}

fn js_now() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    js_iso(ms)
}

fn uuid_v4() -> Result<String, ()> {
    let mut b = [0u8; 16];
    if !fill_random(&mut b) { return Err(()); }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    Ok(format!("{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
}

fn git_stdout(cwd: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn().ok()?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut buf = Vec::new();
                if let Some(mut out) = child.stdout.take() { let _ = std::io::Read::read_to_end(&mut out, &mut buf); }
                if !status.success() { return None; }
                return Some(String::from_utf8_lossy(&buf).into_owned());
            }
            Ok(None) if start.elapsed() < Duration::from_secs(10) => std::thread::sleep(Duration::from_millis(50)),
            _ => { let _ = child.kill(); let _ = child.wait(); return None; }
        }
    }
}

fn git_branch(folder: &str) -> (bool, String) {
    if git_stdout(folder, &["rev-parse", "--show-toplevel"]).is_none() { return (false, "main".into()); }
    let branch = git_stdout(folder, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| "main".into());
    (true, branch)
}

fn invalid_request() -> Value {
    json!({ "ok": false, "error": { "kind": "invalid-request", "message": "invalid request" } })
}

fn kind_result(kind: &str) -> Value {
    ok_value(json!({ "ok": false, "error": { "kind": kind } }))
}

fn ok_project(doc: &Value) -> Value {
    ok_value(json!({ "ok": true, "value": doc }))
}

fn already_added(id: &str) -> Value {
    ok_value(json!({ "ok": false, "error": { "kind": "already-added", "projectId": id } }))
}

fn add_path(request: &Value) -> Option<&str> {
    let obj = request.as_object()?;
    if obj.len() != 1 { return None; }
    let path = obj.get("path")?.as_str()?;
    if !is_win_path(path) { return None; }
    Some(path)
}

fn db_constraint(err: &rusqlite::Error) -> bool {
    matches!(err, rusqlite::Error::SqliteFailure(e, _) if e.code == rusqlite::ErrorCode::ConstraintViolation)
}

fn find_project(conn: &rusqlite::Connection, folder: &str) -> Result<Option<(String, i64, String)>, ()> {
    match conn.query_row("SELECT id, revision, doc FROM projects WHERE repo_root_key = ?1", [norm_path(folder)], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))) {
        Ok(row) => Ok(Some(row)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(_) => Err(()),
    }
}

fn write_loose(tx: &rusqlite::Transaction, id: &str, rev: i64, raw: &str) -> Result<Value, ()> {
    let mut doc: Value = serde_json::from_str(raw).map_err(|_| ())?;
    let obj = doc.as_object_mut().ok_or(())?;
    if obj.get("loose").and_then(|v| v.as_bool()) == Some(true) { return Ok(doc); }
    obj.insert("loose".into(), json!(true));
    let text = serde_json::to_string(&doc).map_err(|_| ())?;
    let root = doc.get("repoRoot").and_then(|v| v.as_str()).ok_or(())?;
    let n = tx.execute("UPDATE projects SET revision = revision + 1, repo_root_key = ?1, doc = ?2 WHERE id = ?3 AND revision = ?4", (norm_path(root), text, id, rev)).map_err(|_| ())?;
    if n != 1 { return Err(()); }
    Ok(doc)
}

enum Saved { Fresh(Value), Existing { id: String, doc: Value }, Missing }

fn insert_project(tx: &rusqlite::Transaction, folder: &str, has_git: bool, branch: &str, loose: bool) -> Result<Saved, ()> {
    let id = uuid_v4()?;
    let mut doc = json!({
        "id": id,
        "name": base_name(folder),
        "repoRoot": folder,
        "hasGit": has_git,
        "defaultBaseBranch": branch,
        "ruleSetIds": [],
        "workspaceSetup": { "copyIgnoredFiles": [], "setupCommand": null },
        "preview": { "kind": "none" },
        "createdAt": js_now(),
    });
    if loose { doc.as_object_mut().ok_or(())?.insert("loose".into(), json!(true)); }
    let text = serde_json::to_string(&doc).map_err(|_| ())?;
    match tx.execute("INSERT INTO projects (id, revision, repo_root_key, doc) VALUES (?1, 1, ?2, ?3)", (&id, norm_path(folder), &text)) {
        Ok(_) => Ok(Saved::Fresh(doc)),
        Err(e) if db_constraint(&e) => {
            let (id, rev, raw) = find_project(tx, folder)?.ok_or(())?;
            let doc = if loose { write_loose(tx, &id, rev, &raw)? } else { serde_json::from_str(&raw).map_err(|_| ())? };
            Ok(Saved::Existing { id, doc })
        }
        Err(_) => Err(()),
    }
}

fn save_project(path: &str, loose: bool) -> Result<Saved, ()> {
    let Some(folder) = resolve_dir(path) else { return Ok(Saved::Missing); };
    let (has_git, branch) = git_branch(&folder);
    let root = DATA_ROOT.lock().ok().and_then(|g| g.clone()).ok_or(())?;
    let mut conn = open_secret_db_ready(&root, false)?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| ())?;
    let saved = if let Some((id, rev, raw)) = find_project(&tx, &folder)? {
        let doc = if loose { write_loose(&tx, &id, rev, &raw)? } else { serde_json::from_str(&raw).map_err(|_| ())? };
        Saved::Existing { id, doc }
    } else {
        insert_project(&tx, &folder, has_git, &branch, loose)?
    };
    if let Saved::Fresh(doc) = &saved {
        append_project_added(&tx, doc.get("id").and_then(|v| v.as_str()).ok_or(())?)?;
    }
    tx.commit().map_err(|_| ())?;
    Ok(saved)
}

fn reply_add(saved: Result<Saved, ()>) -> (Value, Option<String>) {
    match saved {
        Ok(Saved::Fresh(doc)) => (ok_project(&doc), doc.get("id").and_then(|v| v.as_str()).map(str::to_string)),
        Ok(Saved::Existing { id, .. }) => (already_added(&id), None),
        Ok(Saved::Missing) => (kind_result("not-found"), None),
        Err(()) => (internal_error(), None),
    }
}

fn reply_chats(saved: Result<Saved, ()>) -> (Value, Option<String>) {
    let (doc, fresh) = match saved {
        Ok(Saved::Fresh(doc)) => (doc, true),
        Ok(Saved::Existing { doc, .. }) => (doc, false),
        _ => return (internal_error(), None),
    };
    let id = doc.get("id").and_then(|v| v.as_str()).map(str::to_string);
    match normalize_project(doc) {
        Ok(doc) => (ok_value(doc), if fresh { id } else { None }),
        Err(()) => (internal_error(), None),
    }
}

fn project_add(request: &Value) -> (Value, Option<String>) {
    let Some(path) = add_path(request) else { return (invalid_request(), None); };
    reply_add(save_project(path, false))
}

fn project_chats(request: &Value) -> (Value, Option<String>) {
    if !empty_obj(request) { return (invalid_request(), None); }
    let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { return (internal_error(), None); };
    let dir = root.join("chats");
    if std::fs::create_dir_all(&dir).is_err() { return (internal_error(), None); }
    let Some(path) = resolve_dir(&dir.to_string_lossy()) else { return (internal_error(), None); };
    reply_chats(save_project(&path, true))
}

/// `None` when this process does not own the channel. A bad body is `invalid-request`, never `None`.
fn try_rust_project(channel: &str, request: &Value) -> Option<(Value, Option<String>)> {
    Some(match channel {
        "projects:add" => project_add(request),
        "projects:chats" => project_chats(request),
        _ => return None,
    })
}

fn notify_outbox(sidecar: &Sidecar, request: &Value) {
    let fail = || eprintln!("labeo:rust-project-added failed");
    let Some(rx) = sidecar.begin("labeo:rust-project-added", request) else { fail(); return };
    match rx.recv() {
        Ok(reply) if reply.get("ok").and_then(|v| v.as_bool()) == Some(true) => {}
        _ => fail(),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn sched_running() -> std::sync::MutexGuard<'static, HashSet<String>> {
    SCHED_RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

fn load_queued_docs() -> Vec<Value> {
    let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { return Vec::new() };
    let Ok(conn) = open_secret_db(&root, true) else { eprintln!("scheduler: queue read failed"); return Vec::new() };
    let Ok(mut stmt) = conn.prepare("SELECT doc FROM tasks WHERE status = 'queued'") else { eprintln!("scheduler: queue read failed"); return Vec::new() };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else { eprintln!("scheduler: queue read failed"); return Vec::new() };
    rows.filter_map(|row| row.ok()).filter_map(|raw| serde_json::from_str(&raw).ok()).collect()
}

fn arm_scheduler(sidecar: Arc<Sidecar>) {
    let first = !SCHED_READY.swap(true, Ordering::SeqCst);
    if first {
        let timer = Arc::clone(&sidecar);
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(2));
                if timer.is_dead() { break; }
                queue_check(&timer);
            }
        });
    }
    queue_check(&sidecar);
}

struct Checkpoint {
    ok: bool,
    head: Option<String>,
    changed: bool,
}

fn no_checkpoint() -> Checkpoint { Checkpoint { ok: false, head: None, changed: false } }

/// Close the run's checkpoint on the sidecar. The reply is the snapshot only; the database write happens after.
fn ask_checkpoint(sidecar: &Sidecar, ws: &Value, run_id: &str) -> Checkpoint {
    let Some(id) = ws.get("id").and_then(|v| v.as_str()) else { return no_checkpoint() };
    let Some(rx) = sidecar.begin("labeo:rust-close-checkpoint", &json!({ "workspaceId": id, "runId": run_id })) else {
        eprintln!("labeo:rust-close-checkpoint failed");
        return no_checkpoint();
    };
    let Ok(reply) = rx.recv() else {
        eprintln!("labeo:rust-close-checkpoint failed");
        return no_checkpoint();
    };
    if reply.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        eprintln!("labeo:rust-close-checkpoint failed");
        return no_checkpoint();
    }
    let Some(value) = reply.get("value") else { return no_checkpoint() };
    if value.get("ok").and_then(|v| v.as_bool()) != Some(true) { return no_checkpoint() }
    let Some(head) = value.get("head").and_then(|v| v.as_str()) else { return no_checkpoint() };
    let changed = value.get("changed").and_then(|v| v.as_bool()).unwrap_or(false);
    Checkpoint { ok: true, head: Some(head.to_string()), changed }
}

fn load_open_runs() -> Result<Vec<Value>, ()> {
    let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { return Err(()) };
    let conn = open_secret_db(&root, true)?;
    let mut stmt = conn.prepare("SELECT doc FROM runs WHERE status NOT IN ('succeeded', 'failed', 'cancelled', 'interrupted')").map_err(|_| ())?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|_| ())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|_| ())?.into_iter().map(|raw| serde_json::from_str(&raw).map_err(|_| ())).collect()
}

fn read_doc(sql: &str, id: &str) -> Result<Option<Value>, ()> {
    let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { return Err(()) };
    let conn = open_secret_db(&root, true)?;
    match conn.query_row(sql, [id], |row| row.get::<_, String>(0)) {
        Ok(raw) => Ok(Some(serde_json::from_str(&raw).map_err(|_| ())?)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(_) => Err(()),
    }
}

fn read_row(tx: &rusqlite::Transaction, table: &str, id: &str) -> Result<Option<(i64, Value)>, ()> {
    let sql = match table {
        "runs" => "SELECT revision, doc FROM runs WHERE id = ?1",
        "workspaces" => "SELECT revision, doc FROM workspaces WHERE id = ?1",
        _ => return Err(()),
    };
    match tx.query_row(sql, [id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))) {
        Ok((rev, raw)) => Ok(Some((rev, serde_json::from_str(&raw).map_err(|_| ())?))),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(_) => Err(()),
    }
}

fn write_run(tx: &rusqlite::Transaction, id: &str, rev: i64, doc: &Value) -> Result<(), ()> {
    let text = serde_json::to_string(doc).map_err(|_| ())?;
    let task_id = field_str(doc, "taskId")?;
    let status = nested_str(doc, "state", "status")?;
    let n = tx.execute(
        "UPDATE runs SET revision = revision + 1, doc = ?1, task_id = ?2, status = ?3 WHERE id = ?4 AND revision = ?5",
        (text, task_id, status, id, rev),
    ).map_err(|_| ())?;
    if n == 1 { Ok(()) } else { Err(()) }
}

fn write_workspace(tx: &rusqlite::Transaction, id: &str, rev: i64, doc: &Value) -> Result<(), ()> {
    let text = serde_json::to_string(doc).map_err(|_| ())?;
    let n = tx.execute("UPDATE workspaces SET revision = revision + 1, doc = ?1 WHERE id = ?2 AND revision = ?3", (text, id, rev)).map_err(|_| ())?;
    if n == 1 { Ok(()) } else { Err(()) }
}

fn insert_decision(tx: &rusqlite::Transaction, doc: &Value) -> Result<(), ()> {
    let text = serde_json::to_string(doc).map_err(|_| ())?;
    let id = field_str(doc, "id")?;
    let state = nested_str(doc, "status", "state")?;
    saved_bool(tx.execute("INSERT INTO decisions (id, revision, doc, state) VALUES (?1, 1, ?2, ?3)", (id, text, state)))
}

fn void_live_decisions(tx: &rusqlite::Transaction, run_id: &str, at: &str) -> Result<(), ()> {
    let mut stmt = tx.prepare("SELECT id, revision, doc FROM decisions WHERE state = 'open'").map_err(|_| ())?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?))).map_err(|_| ())?;
    let rows = rows.collect::<Result<Vec<_>, _>>().map_err(|_| ())?;
    drop(stmt);
    for (id, rev, raw) in rows {
        let mut doc: Value = serde_json::from_str(&raw).map_err(|_| ())?;
        let kind = doc.get("origin").and_then(|o| o.get("kind")).and_then(|v| v.as_str());
        let origin_run = doc.get("origin").and_then(|o| o.get("runId")).and_then(|v| v.as_str());
        if !matches!(kind, Some("agent-live" | "labeo-mcp")) || origin_run != Some(run_id) { continue; }
        let task_id = field_str(&doc, "taskId")?.to_string();
        doc.as_object_mut().ok_or(())?.insert("status".into(), json!({"state": "void", "reason": "superseded", "at": at}));
        let text = serde_json::to_string(&doc).map_err(|_| ())?;
        let n = tx.execute("UPDATE decisions SET revision = revision + 1, doc = ?1, state = 'void' WHERE id = ?2 AND revision = ?3", (text, &id, rev)).map_err(|_| ())?;
        if n != 1 { return Err(()) }
        append_outbox(tx, "decision.closed", &json!({"type": "decision.closed", "decisionId": id, "taskId": task_id}))?;
    }
    Ok(())
}

fn session_kept(state: &Value) -> bool { state.get("sessionRef").is_some_and(|v| v.is_string()) }

/// shortcut: Claude Code and Cursor only, add an agent here when one is registered.
fn agent_registered(id: &str) -> bool { matches!(id, "claude-code" | "cursor-cli" | "codex-cli" | "grok-api") }

/// Checkpoint first, then one transaction, so a crash before the save is redone next start.
fn commit_run(run_id: &str, cp: Option<&Checkpoint>, partial: bool) -> Result<bool, ()> {
    with_immediate(|tx| {
        let Some((rev, mut doc)) = read_row(tx, "runs", run_id)? else { return Ok(false) };
        let status = nested_str(&doc, "state", "status")?.to_string();
        if matches!(status.as_str(), "succeeded" | "failed" | "cancelled" | "interrupted") { return Ok(false) }
        let at = js_now();
        let state = doc.get("state").cloned().ok_or(())?;
        let kept = session_kept(&state);
        let next = run_life::reduce_run(&state, &json!({"type": "crash-detected"}), &at)?;
        doc.as_object_mut().ok_or(())?.insert("state".into(), next.clone());
        write_run(tx, run_id, rev, &doc)?;
        let task_id = field_str(&doc, "taskId")?.to_string();
        append_outbox(tx, "run.transitioned", &json!({"type": "run.transitioned", "runId": run_id, "taskId": task_id, "from": status, "to": next}))?;
        if let Some(cp) = cp {
            if cp.ok {
                let head = cp.head.clone().ok_or(())?;
                let ws_id = doc.get("workspaceId").and_then(|v| v.as_str()).ok_or(())?.to_string();
                let Some((wrev, mut ws)) = read_row(tx, "workspaces", &ws_id)? else { return Err(()) };
                ws.as_object_mut().ok_or(())?.insert("state".into(), json!({"status": "ready", "since": at, "headSha": head}));
                write_workspace(tx, &ws_id, wrev, &ws)?;
            }
        }
        let Some((trev, mut task)) = read_task(tx, &task_id)? else { return Ok(true) };
        let task_status = nested_str(&task, "state", "status")?.to_string();
        if task_status != "running" && task_status != "needs-decision" { return Ok(true) }
        void_live_decisions(tx, run_id, &at)?;
        let tstate = task.get("state").cloned().ok_or(())?;
        let crashed = task_life::reduce_task(&tstate, &json!({"type": "crash-detected", "runId": run_id}), &at)?;
        write_transition(tx, &task_id, &mut task, trev, &crashed, &task_status)?;
        let decision_id = uuid_v4()?;
        let can_resume = agent_registered(task.get("agentId").and_then(|v| v.as_str()).unwrap_or(""))
            && kept
            && cp.is_some()
            && doc.get("startedWith").and_then(|s| s.get("capabilities")).and_then(|c| c.get("resumeSession")).and_then(|v| v.as_str()) == Some("yes");
        insert_decision(tx, &json!({
            "id": decision_id, "taskId": task_id, "origin": {"kind": "system"},
            "prompt": {"kind": "recovery", "interruptedRunId": run_id, "canResumeSession": can_resume, "hasPartialChanges": partial},
            "explanation": null, "status": {"state": "open"}, "createdAt": at,
        }))?;
        append_outbox(tx, "decision.opened", &json!({"type": "decision.opened", "decisionId": decision_id, "taskId": task_id}))?;
        let decided = task_life::reduce_task(&crashed, &json!({"type": "recovery-decided", "outcome": {"kind": "ask-user", "decisionId": decision_id}}), &at)?;
        write_transition(tx, &task_id, &mut task, trev + 1, &decided, "interrupted")?;
        Ok(true)
    })
}

fn recover_with(ask: &mut dyn FnMut(&Value, &str) -> Checkpoint) -> Result<(), ()> {
    let mut interrupted = Vec::new();
    let mut last_changed: Option<bool> = None;
    for run in load_open_runs()? {
        let status = nested_str(&run, "state", "status")?;
        if matches!(status, "succeeded" | "failed" | "cancelled" | "interrupted") { continue; }
        let run_id = field_str(&run, "id")?.to_string();
        let cp = match run.get("workspaceId").and_then(|v| v.as_str()) {
            Some(id) => match read_doc("SELECT doc FROM workspaces WHERE id = ?1", id)? {
                Some(doc) => {
                    let cp = ask(&doc, &run_id);
                    last_changed = Some(cp.ok && cp.changed);
                    Some(cp)
                }
                None => None,
            },
            None => None,
        };
        if commit_run(&run_id, cp.as_ref(), last_changed.unwrap_or(false))? { interrupted.push(run_id); }
    }
    with_immediate(|tx| append_outbox(tx, "app.recovered", &json!({"type": "app.recovered", "interruptedRunIds": interrupted})))
}

fn recover(sidecar: &Sidecar) -> Result<(), ()> {
    recover_with(&mut |ws, run_id| ask_checkpoint(sidecar, ws, run_id))?;
    notify_outbox(sidecar, &json!({}));
    Ok(())
}

fn queue_check(sidecar: &Arc<Sidecar>) {
    if !SCHED_READY.load(Ordering::SeqCst) { return; }
    if sidecar.is_dead() { sched_running().clear(); return; }
    let ids = {
        let mut running = sched_running();
        let ids = schedule::pick_queued(&load_queued_docs(), &running, now_ms(), SCHED_LIMIT);
        for id in &ids { running.insert(id.clone()); }
        ids
    };
    for id in ids {
        let sidecar = Arc::clone(sidecar);
        std::thread::spawn(move || {
            let Some(rx) = sidecar.begin("labeo:rust-run", &json!({ "taskId": id })) else {
                sched_running().remove(&id);
                return;
            };
            let _ = rx.recv();
            sched_running().remove(&id);
            queue_check(&sidecar);
        });
    }
}

/// JS `String.prototype.trim`: Unicode whitespace, except NEL, plus BOM.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{0085}'))
}

fn exact_obj(v: &Value, len: usize) -> Option<&serde_json::Map<String, Value>> {
    let obj = v.as_object()?;
    if obj.len() != len { return None; }
    Some(obj)
}

fn id_field(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    let s = obj.get(key)?.as_str()?;
    if !is_id(s) { return None; }
    Some(s.to_string())
}

fn text_or_null(obj: &serde_json::Map<String, Value>, key: &str, max: usize) -> Option<Option<String>> {
    match obj.get(key)? {
        Value::Null => Some(None),
        Value::String(s) if is_text(s, max) => Some(Some(s.clone())),
        _ => None,
    }
}

fn parse_rename(v: &Value) -> Option<(String, String)> {
    let obj = exact_obj(v, 2)?;
    let task_id = id_field(obj, "taskId")?;
    let title = obj.get("title")?.as_str()?;
    if !is_text(title, 200) { return None; }
    let name = js_trim(title);
    if name.is_empty() { return None; }
    Some((task_id, name.to_string()))
}

fn parse_effort(v: &Value) -> Option<(String, Option<String>)> {
    let obj = exact_obj(v, 2)?;
    Some((id_field(obj, "taskId")?, text_or_null(obj, "effort", 100)?))
}

fn parse_agent_model(v: &Value) -> Option<(String, String, Option<String>)> {
    let obj = exact_obj(v, 3)?;
    Some((id_field(obj, "taskId")?, id_field(obj, "agentId")?, text_or_null(obj, "model", 100)?))
}

fn saved_reply(result: Result<bool, ()>) -> (Value, Option<Value>) {
    match result {
        Ok(true) => (ok_value(json!(true)), Some(json!({}))),
        Ok(false) => (ok_value(json!(false)), None),
        Err(()) => (internal_error(), None),
    }
}

fn read_task(tx: &rusqlite::Transaction, id: &str) -> Result<Option<(i64, Value)>, ()> {
    match tx.query_row("SELECT revision, doc FROM tasks WHERE id = ?1", [id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))) {
        Ok((rev, raw)) => Ok(Some((rev, serde_json::from_str(&raw).map_err(|_| ())?))),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(_) => Err(()),
    }
}

fn read_run_agent(tx: &rusqlite::Transaction, id: &str) -> Result<Option<String>, ()> {
    match tx.query_row("SELECT doc FROM runs WHERE id = ?1", [id], |row| row.get::<_, String>(0)) {
        Ok(raw) => {
            let doc: Value = serde_json::from_str(&raw).map_err(|_| ())?;
            Ok(doc.get("agentId").and_then(|v| v.as_str()).map(str::to_string))
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(_) => Err(()),
    }
}

fn same_model(doc: &Value, model: Option<&str>) -> bool {
    match doc.get("model") {
        Some(Value::Null) => model.is_none(),
        Some(Value::String(s)) => model == Some(s.as_str()),
        _ => false,
    }
}

fn kept_effort(doc: &Value) -> Value {
    match doc.get("effort") {
        Some(v) if !v.is_null() => v.clone(),
        _ => Value::Null,
    }
}

fn append_task_renamed(tx: &rusqlite::Transaction, task_id: &str) -> Result<(), ()> {
    let id = uuid_v4()?;
    let at = js_now();
    let event = format!("{{\"type\":\"task.renamed\",\"taskId\":{}}}", serde_json::to_string(task_id).map_err(|_| ())?);
    saved_bool(tx.execute("INSERT INTO outbox (id, at, type, event) VALUES (?1, ?2, 'task.renamed', ?3)", (id, at, event)))
}

/// Task row and `task.renamed` commit together. `edit` returning false writes nothing.
fn rewrite_task(id: &str, edit: impl FnOnce(&rusqlite::Transaction, &mut Value) -> Result<bool, ()>) -> Result<bool, ()> {
    let _gate = write_gate();
    let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { return Err(()) };
    let mut conn = open_secret_db(&root, false)?;
    if conn.execute_batch("PRAGMA foreign_keys = ON").is_err() { return Err(()) }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| ())?;
    let Some((rev, mut doc)) = read_task(&tx, id)? else { return Ok(false) };
    if !edit(&tx, &mut doc)? { return Ok(false) }
    let obj = doc.as_object_mut().ok_or(())?;
    obj.insert("revision".into(), json!(rev + 1));
    let text = serde_json::to_string(&doc).map_err(|_| ())?;
    let project = field_str(&doc, "projectId")?;
    let status = nested_str(&doc, "state", "status")?;
    let n = tx.execute("UPDATE tasks SET revision = revision + 1, doc = ?1, project_id = ?2, status = ?3 WHERE id = ?4 AND revision = ?5", (text, project, status, id, rev)).map_err(|_| ())?;
    if n != 1 { return Err(()) }
    append_task_renamed(&tx, id)?;
    tx.commit().map_err(|_| ())?;
    Ok(true)
}

fn apply_agent(tx: &rusqlite::Transaction, doc: &mut Value, agent: &str, model: Option<&str>) -> Result<bool, ()> {
    let status = nested_str(doc, "state", "status")?;
    if matches!(status, "queued" | "running" | "needs-decision") { return Ok(false); }
    let run_ids: Vec<String> = doc.get("runIds").and_then(|v| v.as_array()).ok_or(())?.iter().map(|v| v.as_str().map(str::to_string)).collect::<Option<_>>().ok_or(())?;
    let from_run = match run_ids.last() {
        Some(run_id) => read_run_agent(tx, run_id)?,
        None => None,
    };
    let current = match from_run {
        Some(agent_id) => agent_id,
        None => field_str(doc, "agentId")?.to_string(),
    };
    let same = agent == current;
    let effort = if same && same_model(doc, model) { kept_effort(doc) } else { Value::Null };
    let switched = !same && !run_ids.is_empty();
    let obj = doc.as_object_mut().ok_or(())?;
    obj.insert("agentId".into(), json!(agent));
    obj.insert("model".into(), match model { Some(m) => json!(m), None => Value::Null });
    obj.insert("effort".into(), effort);
    if switched { obj.insert("agentSwitch".into(), json!({ "from": current })); } else { obj.remove("agentSwitch"); }
    Ok(true)
}

fn task_rename(request: &Value) -> (Value, Option<Value>) {
    let Some((id, title)) = parse_rename(request) else { return (invalid_request(), None); };
    saved_reply(rewrite_task(&id, |_tx, doc| {
        doc.as_object_mut().ok_or(())?.insert("title".into(), Value::String(title));
        Ok(true)
    }))
}

fn task_set_effort(request: &Value) -> (Value, Option<Value>) {
    let Some((id, effort)) = parse_effort(request) else { return (invalid_request(), None); };
    saved_reply(rewrite_task(&id, |_tx, doc| {
        let value = match effort { Some(s) => Value::String(s), None => Value::Null };
        doc.as_object_mut().ok_or(())?.insert("effort".into(), value);
        Ok(true)
    }))
}

fn task_set_agent_model(request: &Value) -> (Value, Option<Value>) {
    let Some((id, agent, model)) = parse_agent_model(request) else { return (invalid_request(), None); };
    // shortcut: Claude Code and Cursor only, add an agent here when one is registered.
    if !agent_registered(&agent) { return (ok_value(json!(false)), None); }
    saved_reply(rewrite_task(&id, |tx, doc| apply_agent(tx, doc, &agent, model.as_deref())))
}

fn with_immediate<T>(f: impl FnOnce(&rusqlite::Transaction) -> Result<T, ()>) -> Result<T, ()> {
    let _gate = write_gate();
    let Some(root) = DATA_ROOT.lock().ok().and_then(|g| g.clone()) else { return Err(()) };
    let mut conn = open_secret_db(&root, false)?;
    if conn.execute_batch("PRAGMA foreign_keys = ON").is_err() { return Err(()) }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| ())?;
    let out = f(&tx)?;
    tx.commit().map_err(|_| ())?;
    Ok(out)
}

fn append_outbox(tx: &rusqlite::Transaction, kind: &str, event: &Value) -> Result<(), ()> {
    let id = uuid_v4()?;
    let text = serde_json::to_string(event).map_err(|_| ())?;
    saved_bool(tx.execute("INSERT INTO outbox (id, at, type, event) VALUES (?1, ?2, ?3, ?4)", (id, js_now(), kind, text)))
}

fn write_transition(tx: &rusqlite::Transaction, id: &str, doc: &mut Value, rev: i64, next: &Value, from: &str) -> Result<(), ()> {
    let obj = doc.as_object_mut().ok_or(())?;
    obj.insert("state".into(), next.clone());
    obj.insert("revision".into(), json!(rev + 1));
    let text = serde_json::to_string(doc).map_err(|_| ())?;
    let project = field_str(doc, "projectId")?;
    let status = next.get("status").and_then(|v| v.as_str()).ok_or(())?;
    let n = tx.execute("UPDATE tasks SET revision = revision + 1, doc = ?1, project_id = ?2, status = ?3 WHERE id = ?4 AND revision = ?5", (text, project, status, id, rev)).map_err(|_| ())?;
    if n != 1 { return Err(()) }
    append_outbox(tx, "task.transitioned", &json!({"type": "task.transitioned", "taskId": id, "from": from, "to": next}))
}

fn apply_task_event(task_id: &str, event: &Value) -> Result<bool, ()> {
    with_immediate(|tx| {
        let Some((rev, mut doc)) = read_task(tx, task_id)? else { return Ok(false) };
        let from = nested_str(&doc, "state", "status")?.to_string();
        let state = doc.get("state").cloned().ok_or(())?;
        let Ok(next) = task_life::reduce_task(&state, event, &js_now()) else { return Ok(false) };
        write_transition(tx, task_id, &mut doc, rev, &next, &from)?;
        Ok(true)
    })
}

fn void_open_decisions(tx: &rusqlite::Transaction, task_id: &str, at: &str) -> Result<(), ()> {
    let mut stmt = tx.prepare("SELECT id, revision, doc FROM decisions WHERE state = 'open' AND json_extract(doc, '$.taskId') = ?1").map_err(|_| ())?;
    let rows = stmt.query_map([task_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?))).map_err(|_| ())?;
    let rows = rows.collect::<Result<Vec<_>, _>>().map_err(|_| ())?;
    drop(stmt);
    for (id, rev, raw) in rows {
        let mut doc: Value = serde_json::from_str(&raw).map_err(|_| ())?;
        doc.as_object_mut().ok_or(())?.insert("status".into(), json!({"state": "void", "reason": "task-cancelled", "at": at}));
        let text = serde_json::to_string(&doc).map_err(|_| ())?;
        let n = tx.execute("UPDATE decisions SET revision = revision + 1, doc = ?1, state = 'void' WHERE id = ?2 AND revision = ?3", (text, &id, rev)).map_err(|_| ())?;
        if n != 1 { return Err(()) }
        append_outbox(tx, "decision.closed", &json!({"type": "decision.closed", "decisionId": id, "taskId": task_id}))?;
    }
    Ok(())
}

enum IdleCancel { Missing, Already, Saved }

fn cancel_idle(task_id: &str) -> Result<IdleCancel, ()> {
    with_immediate(|tx| {
        let Some((rev, mut doc)) = read_task(tx, task_id)? else { return Ok(IdleCancel::Missing) };
        let from = nested_str(&doc, "state", "status")?.to_string();
        if from == "cancelled" { return Ok(IdleCancel::Already) }
        let at = js_now();
        let state = doc.get("state").cloned().ok_or(())?;
        let next = task_life::reduce_task(&state, &json!({"type": "cancel"}), &at)?;
        void_open_decisions(tx, task_id, &at)?;
        write_transition(tx, task_id, &mut doc, rev, &next, &from)?;
        Ok(IdleCancel::Saved)
    })
}

fn id_list(tx: &rusqlite::Transaction, sql: &str, id: &str) -> Result<Vec<String>, ()> {
    let mut stmt = tx.prepare(sql).map_err(|_| ())?;
    let rows = stmt.query_map([id], |row| row.get::<_, String>(0)).map_err(|_| ())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|_| ())
}

fn delete_task_records(task_id: &str) -> Result<bool, ()> {
    with_immediate(|tx| {
        let Some((_, doc)) = read_task(tx, task_id)? else { return Ok(false) };
        let mut workspaces = Vec::new();
        let mut keep = |ws: &str| { if !ws.is_empty() && !workspaces.iter().any(|x: &String| x == ws) { workspaces.push(ws.to_string()); } };
        if let Some(ws) = doc.get("state").and_then(|s| s.get("workspaceId")).and_then(|v| v.as_str()) { keep(ws); }
        let mut stmt = tx.prepare("SELECT id, doc FROM runs WHERE task_id = ?1").map_err(|_| ())?;
        let runs = stmt.query_map([task_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(|_| ())?;
        let runs = runs.collect::<Result<Vec<_>, _>>().map_err(|_| ())?;
        drop(stmt);
        for (id, raw) in &runs {
            let run: Value = serde_json::from_str(raw).map_err(|_| ())?;
            if let Some(ws) = run.get("workspaceId").and_then(|v| v.as_str()) { keep(ws); }
            saved_bool(tx.execute("DELETE FROM runs WHERE id = ?1", [id]))?;
        }
        for ws in &workspaces {
            tx.execute("DELETE FROM workspaces WHERE id = ?1", [ws]).map_err(|_| ())?;
        }
        for id in id_list(tx, "SELECT id FROM decisions WHERE json_extract(doc, '$.taskId') = ?1", task_id)? {
            tx.execute("DELETE FROM decisions WHERE id = ?1", [&id]).map_err(|_| ())?;
        }
        for id in id_list(tx, "SELECT id FROM explanations WHERE task_id = ?1", task_id)? {
            tx.execute("DELETE FROM explanations WHERE id = ?1", [&id]).map_err(|_| ())?;
        }
        saved_bool(tx.execute("DELETE FROM tasks WHERE id = ?1", [task_id]))?;
        append_outbox(tx, "task.deleted", &json!({"type": "task.deleted", "taskId": task_id}))?;
        Ok(true)
    })
}

/// `(ok, failed, value, error kind, notify body)`. `failed` is a database error, not a refused condition.
fn run_task_ask(ask: &TaskAsk) -> (bool, bool, Option<String>, Option<String>, Option<Value>) {
    let saved = || json!({});
    let edit = |result: Result<bool, ()>| match result {
        Ok(true) => (true, false, None, None, Some(saved())),
        Ok(false) => (false, false, None, None, None),
        Err(()) => { eprintln!("task: save failed"); (false, true, None, None, None) }
    };
    match ask {
        TaskAsk::Bad { .. } => (false, false, None, None, None),
        TaskAsk::Transition { task_id, event, .. } => match apply_task_event(task_id, event) {
            Ok(true) => (true, false, None, None, Some(saved())),
            Ok(false) => (false, false, None, None, None),
            Err(()) => { eprintln!("task: save failed"); (false, true, None, None, None) }
        },
        TaskAsk::CancelIdle { task_id, .. } => match cancel_idle(task_id) {
            Ok(IdleCancel::Missing) => (false, false, None, None, None),
            Ok(IdleCancel::Already) => (true, false, None, None, None),
            Ok(IdleCancel::Saved) => (true, false, None, None, Some(saved())),
            Err(()) => { eprintln!("task: save failed"); (false, true, None, None, None) }
        },
        TaskAsk::Delete { task_id, .. } => match delete_task_records(task_id) {
            Ok(true) => (true, false, None, None, Some(saved())),
            Ok(false) => (false, false, None, None, None),
            Err(()) => { eprintln!("task: save failed"); (false, true, None, None, None) }
        },
        TaskAsk::Create { request, .. } => create_line(request),
        TaskAsk::SetModel { task_id, model, .. } => edit(commit_set_model(task_id, model.as_deref())),
        TaskAsk::SetEffort { task_id, effort, .. } => edit(commit_set_effort(task_id, effort.as_deref())),
    }
}

fn create_line(request: &Value) -> (bool, bool, Option<String>, Option<String>, Option<Value>) {
    let (reply, _kept) = task_create(request);
    if reply.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        if reply.get("error").and_then(|e| e.get("kind")).and_then(|k| k.as_str()) == Some("internal") { eprintln!("task: save failed"); }
        return (false, true, None, None, None);
    }
    let inner = &reply["value"];
    if inner.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        let Some(id) = inner.get("value").and_then(|v| v.as_str()).map(str::to_string) else {
            eprintln!("task: save failed");
            return (false, true, None, None, None);
        };
        return (true, false, Some(id), None, Some(json!({})));
    }
    match inner.get("error").and_then(|e| e.get("kind")).and_then(|k| k.as_str()) {
        Some(kind @ ("empty" | "agent-not-found" | "project-not-found")) => (false, false, None, Some(kind.to_string()), None),
        _ => { eprintln!("task: save failed"); (false, true, None, None, None) }
    }
}

fn commit_set_model(task_id: &str, model: Option<&str>) -> Result<bool, ()> {
    rewrite_task(task_id, |_tx, doc| {
        let same = same_model(doc, model);
        let effort = if same { kept_effort(doc) } else { Value::Null };
        let obj = doc.as_object_mut().ok_or(())?;
        obj.insert("model".into(), match model { Some(m) => json!(m), None => Value::Null });
        obj.insert("effort".into(), effort);
        Ok(true)
    })
}

fn commit_set_effort(task_id: &str, effort: Option<&str>) -> Result<bool, ()> {
    rewrite_task(task_id, |_tx, doc| {
        doc.as_object_mut().ok_or(())?.insert("effort".into(), match effort { Some(s) => json!(s), None => Value::Null });
        Ok(true)
    })
}

fn commit_workspace(ws: &Value) -> Result<bool, ()> {
    let id = field_str(ws, "id")?.to_string();
    let doc = serde_json::to_string(ws).map_err(|_| ())?;
    with_immediate(|tx| saved_bool(tx.execute("INSERT INTO workspaces (id, revision, doc) VALUES (?1, 1, ?2)", (id, doc))).map(|()| true))
}

/// One transaction: the run Node built, then `run-started` on the task. Not queued: nothing is written.
fn commit_run_begin(run: &Value) -> Result<bool, ()> {
    let run_id = field_str(run, "id")?.to_string();
    let task_id = field_str(run, "taskId")?.to_string();
    let workspace_id = field_str(run, "workspaceId")?.to_string();
    let state = run.get("state").cloned().filter(|s| s.get("status").and_then(|v| v.as_str()) == Some("preparing")).ok_or(())?;
    let at = state.get("since").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).ok_or(())?.to_string();
    with_immediate(|tx| {
        let Some((rev, mut task)) = read_task(tx, &task_id)? else { return Ok(false) };
        let from = nested_str(&task, "state", "status")?.to_string();
        if from != "queued" { return Ok(false) }
        if !task.get("runIds").and_then(|v| v.as_array()).is_some_and(|ids| ids.iter().all(|v| v.is_string())) { return Err(()) }
        let doc = serde_json::to_string(run).map_err(|_| ())?;
        saved_bool(tx.execute("INSERT INTO runs (id, revision, doc, task_id, status) VALUES (?1, 1, ?2, ?3, 'preparing')", (&run_id, doc, &task_id)))?;
        append_outbox(tx, "run.transitioned", &json!({"type": "run.transitioned", "runId": run_id, "taskId": task_id, "from": Value::Null, "to": state}))?;
        let tstate = task.get("state").cloned().ok_or(())?;
        let next = task_life::reduce_task(&tstate, &json!({"type": "run-started", "runId": run_id, "workspaceId": workspace_id}), &at)?;
        let obj = task.as_object_mut().ok_or(())?;
        obj.get_mut("runIds").and_then(|v| v.as_array_mut()).ok_or(())?.push(Value::String(run_id.clone()));
        obj.remove("agentSwitch");
        // Two Node puts in this transaction (runIds, then run-started) land as one row at rev+2.
        obj.insert("state".into(), next.clone());
        obj.insert("revision".into(), json!(rev + 2));
        let text = serde_json::to_string(&task).map_err(|_| ())?;
        let project = task.get("projectId").and_then(|v| v.as_str()).ok_or(())?.to_string();
        let status = next.get("status").and_then(|v| v.as_str()).ok_or(())?.to_string();
        let n = tx.execute("UPDATE tasks SET revision = revision + 2, doc = ?1, project_id = ?2, status = ?3 WHERE id = ?4 AND revision = ?5", (text, project, status, &task_id, rev)).map_err(|_| ())?;
        if n != 1 { return Err(()) }
        append_outbox(tx, "task.transitioned", &json!({"type": "task.transitioned", "taskId": task_id, "from": from, "to": next}))?;
        Ok(true)
    })
}

/// `failStart`: prepare-failed on the run and run-failed on the task, attempt 1, no retry.
fn commit_prepare_failed(task_id: &str, run_id: &str, failure: &Value) -> Result<bool, ()> {
    if !failure.is_object() { return Ok(false) }
    with_immediate(|tx| {
        let Some((rev, mut doc)) = read_row(tx, "runs", run_id)? else { return Ok(false) };
        if field_str(&doc, "taskId")? != task_id { return Ok(false) }
        let from = nested_str(&doc, "state", "status")?.to_string();
        let state = doc.get("state").cloned().ok_or(())?;
        let at = js_now();
        let Ok(next) = run_life::reduce_run(&state, &json!({"type": "prepare-failed", "failure": failure}), &at) else { return Ok(false) };
        doc.as_object_mut().ok_or(())?.insert("state".into(), next.clone());
        write_run(tx, run_id, rev, &doc)?;
        append_outbox(tx, "run.transitioned", &json!({"type": "run.transitioned", "runId": run_id, "taskId": task_id, "from": from, "to": next}))?;
        let Some((trev, mut task)) = read_task(tx, task_id)? else { return Err(()) };
        let tfrom = nested_str(&task, "state", "status")?.to_string();
        let tstate = task.get("state").cloned().ok_or(())?;
        let tevent = json!({"type": "run-failed", "runId": run_id, "attempt": 1, "failure": failure, "retryAt": Value::Null});
        let Ok(tnext) = task_life::reduce_task(&tstate, &tevent, &at) else { return Err(()) };
        write_transition(tx, task_id, &mut task, trev, &tnext, &tfrom)?;
        Ok(true)
    })
}

enum SaveDone { Wrote, Skip, Rejected }

fn apply_run_event(tx: &rusqlite::Transaction, run_id: &str, event: &Value, at: &str) -> Result<Value, ()> {
    let Some((rev, mut doc)) = read_row(tx, "runs", run_id)? else { return Err(()) };
    let from = nested_str(&doc, "state", "status")?.to_string();
    let state = doc.get("state").cloned().ok_or(())?;
    let next = run_life::reduce_run(&state, event, at)?;
    let task_id = field_str(&doc, "taskId")?.to_string();
    doc.as_object_mut().ok_or(())?.insert("state".into(), next.clone());
    write_run(tx, run_id, rev, &doc)?;
    append_outbox(tx, "run.transitioned", &json!({"type": "run.transitioned", "runId": run_id, "taskId": task_id, "from": from, "to": next}))?;
    Ok(next)
}

fn apply_task_in(tx: &rusqlite::Transaction, task_id: &str, event: &Value, at: &str) -> Result<(), ()> {
    let Some((rev, mut doc)) = read_task(tx, task_id)? else { return Err(()) };
    let from = nested_str(&doc, "state", "status")?.to_string();
    let state = doc.get("state").cloned().ok_or(())?;
    let next = task_life::reduce_task(&state, event, at)?;
    write_transition(tx, task_id, &mut doc, rev, &next, &from)
}

fn read_decision(tx: &rusqlite::Transaction, id: &str) -> Result<Option<(i64, Value)>, ()> {
    match tx.query_row("SELECT revision, doc FROM decisions WHERE id = ?1", [id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))) {
        Ok((rev, raw)) => Ok(Some((rev, serde_json::from_str(&raw).map_err(|_| ())?))),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(_) => Err(()),
    }
}

fn write_decision(tx: &rusqlite::Transaction, id: &str, rev: i64, doc: &Value) -> Result<(), ()> {
    let text = serde_json::to_string(doc).map_err(|_| ())?;
    let state = nested_str(doc, "status", "state")?;
    let n = tx.execute("UPDATE decisions SET revision = revision + 1, doc = ?1, state = ?2 WHERE id = ?3 AND revision = ?4", (text, state, id, rev)).map_err(|_| ())?;
    if n == 1 { Ok(()) } else { Err(()) }
}

fn defer_if_waiting(tx: &rusqlite::Transaction, run_id: &str, at: &str) -> Result<(), ()> {
    let Some((_, doc)) = read_row(tx, "runs", run_id)? else { return Ok(()) };
    if nested_str(&doc, "state", "status")? != "awaiting-input" { return Ok(()) }
    let decision_id = doc.get("state").and_then(|s| s.get("decisionId")).and_then(|v| v.as_str()).ok_or(())?.to_string();
    let task_id = field_str(&doc, "taskId")?.to_string();
    apply_run_event(tx, run_id, &json!({"type": "decision-deferred"}), at)?;
    let Some((_, task)) = read_task(tx, &task_id)? else { return Ok(()) };
    if nested_str(&task, "state", "status")? == "needs-decision" && task.get("state").and_then(|s| s.get("waitingRunId")).and_then(|v| v.as_str()) == Some(run_id) {
        apply_task_in(tx, &task_id, &json!({"type": "decision-deferred", "decisionId": decision_id}), at)?;
    }
    Ok(())
}

fn commit_spawned(run_id: &str) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| { apply_run_event(tx, run_id, &json!({"type": "spawned", "pid": -1, "sessionRef": Value::Null}), &at)?; Ok(SaveDone::Wrote) })
}

fn commit_session_ref(run_id: &str, session_ref: &str) -> Result<SaveDone, ()> {
    with_immediate(|tx| {
        let Some((rev, mut doc)) = read_row(tx, "runs", run_id)? else { return Ok(SaveDone::Skip) };
        let status = nested_str(&doc, "state", "status")?.to_string();
        if status != "running" && status != "awaiting-input" { return Ok(SaveDone::Skip) }
        doc.get_mut("state").and_then(|s| s.as_object_mut()).ok_or(())?.insert("sessionRef".into(), json!(session_ref));
        write_run(tx, run_id, rev, &doc)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_open_decision(decision: &Value) -> Result<SaveDone, ()> {
    let decision_id = field_str(decision, "id")?.to_string();
    let task_id = field_str(decision, "taskId")?.to_string();
    let run_id = decision.get("origin").and_then(|o| o.get("runId")).and_then(|v| v.as_str()).ok_or(())?.to_string();
    let kind = decision.get("prompt").and_then(|p| p.get("kind")).and_then(|v| v.as_str()).ok_or(())?.to_string();
    let at = js_now();
    with_immediate(|tx| {
        let Some((_, run)) = read_row(tx, "runs", &run_id)? else { return Ok(SaveDone::Rejected) };
        if nested_str(&run, "state", "status")? != "running" { return Ok(SaveDone::Rejected) }
        insert_decision(tx, decision)?;
        append_outbox(tx, "decision.opened", &json!({"type": "decision.opened", "decisionId": decision_id, "taskId": task_id}))?;
        apply_run_event(tx, &run_id, &json!({"type": "decision-needed", "decisionId": decision_id}), &at)?;
        apply_task_in(tx, &task_id, &json!({"type": "run-awaiting-input", "runId": run_id, "decisionId": decision_id, "decisionKind": kind}), &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_session_ended(run_id: &str) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| {
        void_live_decisions(tx, run_id, &at)?;
        defer_if_waiting(tx, run_id, &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_stop_waiting(run_id: &str) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| {
        let Some((_, doc)) = read_row(tx, "runs", run_id)? else { return Ok(SaveDone::Skip) };
        if nested_str(&doc, "state", "status")? != "awaiting-input" { return Ok(SaveDone::Skip) }
        let decision_id = doc.get("state").and_then(|s| s.get("decisionId")).and_then(|v| v.as_str()).ok_or(())?.to_string();
        let task_id = field_str(&doc, "taskId")?.to_string();
        if let Some((rev, mut decision)) = read_decision(tx, &decision_id)? {
            if nested_str(&decision, "status", "state")? == "open" {
                decision.as_object_mut().ok_or(())?.insert("status".into(), json!({"state": "void", "reason": "superseded", "at": at}));
                write_decision(tx, &decision_id, rev, &decision)?;
                append_outbox(tx, "decision.closed", &json!({"type": "decision.closed", "decisionId": decision_id, "taskId": task_id}))?;
            }
        }
        apply_run_event(tx, run_id, &json!({"type": "decision-deferred"}), &at)?;
        let Some((_, task)) = read_task(tx, &task_id)? else { return Ok(SaveDone::Wrote) };
        if nested_str(&task, "state", "status")? == "needs-decision" && task.get("state").and_then(|s| s.get("waitingRunId")).and_then(|v| v.as_str()) == Some(run_id) {
            apply_task_in(tx, &task_id, &json!({"type": "decision-deferred", "decisionId": decision_id}), &at)?;
        }
        Ok(SaveDone::Wrote)
    })
}

fn commit_set_agent(run_id: &str, agent_id: &str, model: &Value, failed_over: Option<&Value>) -> Result<SaveDone, ()> {
    with_immediate(|tx| {
        let Some((rev, mut doc)) = read_row(tx, "runs", run_id)? else { return Ok(SaveDone::Skip) };
        let obj = doc.as_object_mut().ok_or(())?;
        obj.insert("agentId".into(), json!(agent_id));
        obj.get_mut("startedWith").and_then(|s| s.as_object_mut()).ok_or(())?.insert("model".into(), model.clone());
        if let Some(from) = failed_over { obj.insert("failedOverFrom".into(), from.clone()); }
        write_run(tx, run_id, rev, &doc)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_finished(run_id: &str, report: &Value) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| { apply_run_event(tx, run_id, &json!({"type": "finished", "report": report}), &at)?; Ok(SaveDone::Wrote) })
}

fn commit_run_failed(task_id: &str, run_id: &str, attempt: i64, failure: &Value) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| {
        apply_task_in(tx, task_id, &json!({"type": "run-failed", "runId": run_id, "attempt": attempt, "failure": failure, "retryAt": Value::Null}), &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_cancel_task(task_id: &str) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| { apply_task_in(tx, task_id, &json!({"type": "cancel"}), &at)?; Ok(SaveDone::Wrote) })
}

fn commit_collect_failed(run_id: &str, task_id: &str, run_failure: &Value, task_failure: &Value) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| {
        apply_run_event(tx, run_id, &json!({"type": "collect-failed", "failure": run_failure}), &at)?;
        apply_task_in(tx, task_id, &json!({"type": "run-failed", "runId": run_id, "attempt": 1, "failure": task_failure, "retryAt": Value::Null}), &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_collected(run_id: &str, task_id: &str, workspace_id: &str, head_sha: &str, usage: &Value, result: &Value, change_set: Option<&Value>) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| {
        let Some((rev, mut ws)) = read_row(tx, "workspaces", workspace_id)? else { return Err(()) };
        ws.as_object_mut().ok_or(())?.insert("state".into(), json!({"status": "ready", "since": at, "headSha": head_sha}));
        write_workspace(tx, workspace_id, rev, &ws)?;
        if let Some(change_set) = change_set {
            let id = field_str(change_set, "id")?.to_string();
            let text = serde_json::to_string(change_set).map_err(|_| ())?;
            saved_bool(tx.execute("INSERT INTO change_sets (id, revision, doc) VALUES (?1, 1, ?2)", (&id, text)))?;
            append_outbox(tx, "changeset.created", &json!({"type": "changeset.created", "changeSetId": id, "runId": run_id, "taskId": task_id}))?;
        }
        apply_run_event(tx, run_id, &json!({"type": "collected", "result": result, "usage": usage}), &at)?;
        apply_task_in(tx, task_id, &json!({"type": "run-finished", "runId": run_id, "result": result}), &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn answer_follow_up(prompt: &Value, answer: &Value) -> String {
    let asked = prompt.get("text").and_then(|v| v.as_str()).unwrap_or("");
    let text = match answer.get("kind").and_then(|k| k.as_str()) {
        Some("question") => answer.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        Some("choice") if prompt.get("kind").and_then(|k| k.as_str()) == Some("choice") => {
            let id = answer.get("optionId").and_then(|v| v.as_str()).unwrap_or("");
            prompt.get("options").and_then(|o| o.as_array()).and_then(|opts| {
                opts.iter().find(|o| o.get("id").and_then(|v| v.as_str()) == Some(id)).and_then(|o| o.get("label").and_then(|v| v.as_str()).map(str::to_string))
            }).unwrap_or_else(|| id.to_string())
        }
        _ => String::new(),
    };
    format!("You asked: \"{asked}\"\nThe user answered: \"{text}\"\nContinue the task with this answer.")
}

fn mark_answered(decision: &mut Value, answer: &Value, at: &str) -> Result<(), ()> {
    decision.as_object_mut().ok_or(())?.insert("status".into(), json!({"state": "answered", "answer": answer, "answeredAt": at}));
    Ok(())
}

fn commit_answer_live(decision_id: &str, answer: &Value) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| {
        let Some((rev, mut decision)) = read_decision(tx, decision_id)? else { return Ok(SaveDone::Rejected) };
        if nested_str(&decision, "status", "state")? != "open" { return Ok(SaveDone::Rejected) }
        let task_id = field_str(&decision, "taskId")?.to_string();
        let run_id = decision.get("origin").and_then(|o| o.get("runId")).and_then(|v| v.as_str()).ok_or(())?.to_string();
        mark_answered(&mut decision, answer, &at)?;
        write_decision(tx, decision_id, rev, &decision)?;
        append_outbox(tx, "decision.closed", &json!({"type": "decision.closed", "decisionId": decision_id, "taskId": task_id}))?;
        apply_run_event(tx, &run_id, &json!({"type": "answer-delivered"}), &at)?;
        apply_task_in(tx, &task_id, &json!({"type": "decision-answered", "decisionId": decision_id, "then": {"kind": "continue-live"}}), &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_answer_turn(decision_id: &str, answer: &Value) -> Result<SaveDone, ()> {
    let kind = answer.get("kind").and_then(|k| k.as_str());
    if kind != Some("question") && kind != Some("choice") { return Ok(SaveDone::Rejected) }
    let at = js_now();
    with_immediate(|tx| {
        let Some((rev, mut decision)) = read_decision(tx, decision_id)? else { return Ok(SaveDone::Rejected) };
        if nested_str(&decision, "status", "state")? != "open" { return Ok(SaveDone::Rejected) }
        let task_id = field_str(&decision, "taskId")?.to_string();
        let run_id = decision.get("origin").and_then(|o| o.get("runId")).and_then(|v| v.as_str()).ok_or(())?.to_string();
        let Some((_, task)) = read_task(tx, &task_id)? else { return Ok(SaveDone::Rejected) };
        if nested_str(&task, "state", "status")? != "needs-decision" { return Ok(SaveDone::Rejected) }
        let Some(workspace_id) = task.get("state").and_then(|s| s.get("workspaceId")).and_then(|v| v.as_str()).map(str::to_string) else { return Ok(SaveDone::Rejected) };
        let Some((_, run)) = read_row(tx, "runs", &run_id)? else { return Ok(SaveDone::Rejected) };
        let session = if nested_str(&run, "state", "status")? == "succeeded" { run.get("state").and_then(|s| s.get("sessionRef")).and_then(|v| v.as_str()).map(str::to_string) } else { None };
        let can_resume = run.get("startedWith").and_then(|s| s.get("capabilities")).and_then(|c| c.get("resumeSession")).and_then(|v| v.as_str()) == Some("yes");
        let prompt = decision.get("prompt").cloned().unwrap_or(Value::Null);
        mark_answered(&mut decision, answer, &at)?;
        let next = match session {
            Some(session_ref) if can_resume => json!({"kind": "answer", "workspaceId": workspace_id, "decisionId": decision_id, "resumeSession": session_ref}),
            _ => json!({"kind": "follow-up", "workspaceId": workspace_id, "message": answer_follow_up(&prompt, answer), "resumeSession": Value::Null}),
        };
        write_decision(tx, decision_id, rev, &decision)?;
        append_outbox(tx, "decision.closed", &json!({"type": "decision.closed", "decisionId": decision_id, "taskId": task_id}))?;
        apply_task_in(tx, &task_id, &json!({"type": "decision-answered", "decisionId": decision_id, "then": {"kind": "queue", "next": next}}), &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_answer_recovery(decision_id: &str, answer: &Value) -> Result<SaveDone, ()> {
    let action = answer.get("action").and_then(|a| a.as_str()).ok_or(())?;
    if answer.get("kind").and_then(|k| k.as_str()) != Some("recovery") { return Ok(SaveDone::Rejected) }
    let at = js_now();
    with_immediate(|tx| {
        let Some((rev, mut decision)) = read_decision(tx, decision_id)? else { return Ok(SaveDone::Rejected) };
        if nested_str(&decision, "status", "state")? != "open" { return Ok(SaveDone::Rejected) }
        if decision.get("prompt").and_then(|p| p.get("kind")).and_then(|v| v.as_str()) != Some("recovery") { return Ok(SaveDone::Rejected) }
        let task_id = field_str(&decision, "taskId")?.to_string();
        let interrupted = decision.get("prompt").and_then(|p| p.get("interruptedRunId")).and_then(|v| v.as_str()).ok_or(())?.to_string();
        let can_resume = decision.get("prompt").and_then(|p| p.get("canResumeSession")).and_then(|v| v.as_bool()).unwrap_or(false);
        let Some((_, task)) = read_task(tx, &task_id)? else { return Ok(SaveDone::Rejected) };
        if nested_str(&task, "state", "status")? != "needs-decision" { return Ok(SaveDone::Rejected) }
        let workspace_id = task.get("state").and_then(|s| s.get("workspaceId")).and_then(|v| v.as_str()).map(str::to_string);
        let session = match read_row(tx, "runs", &interrupted)? {
            Some((_, run)) if nested_str(&run, "state", "status")? == "interrupted" => run.get("state").and_then(|s| s.get("sessionRef")).and_then(|v| v.as_str()).map(str::to_string),
            _ => None,
        };
        if action == "resume-session" && (!can_resume || session.is_none() || workspace_id.is_none()) { return Ok(SaveDone::Rejected) }
        if action == "restart-fresh" && workspace_id.is_none() { return Ok(SaveDone::Rejected) }
        mark_answered(&mut decision, answer, &at)?;
        write_decision(tx, decision_id, rev, &decision)?;
        append_outbox(tx, "decision.closed", &json!({"type": "decision.closed", "decisionId": decision_id, "taskId": task_id}))?;
        if action == "cancel-task" {
            apply_task_in(tx, &task_id, &json!({"type": "cancel"}), &at)?;
            return Ok(SaveDone::Wrote);
        }
        let workspace_id = workspace_id.ok_or(())?;
        let resume = if action == "resume-session" { session.map(Value::String).unwrap_or(Value::Null) } else { Value::Null };
        let next = json!({"kind": "recover", "workspaceId": workspace_id, "interruptedRunId": interrupted, "resumeSession": resume});
        apply_task_in(tx, &task_id, &json!({"type": "decision-answered", "decisionId": decision_id, "then": {"kind": "queue", "next": next}}), &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_mcp_pending(decision_id: &str, run_id: &str, task_id: &str) -> Result<SaveDone, ()> {
    let at = js_now();
    with_immediate(|tx| {
        let Some((rev, mut decision)) = read_decision(tx, decision_id)? else { return Ok(SaveDone::Skip) };
        if nested_str(&decision, "status", "state")? != "open" { return Ok(SaveDone::Skip) }
        if field_str(&decision, "taskId")? != task_id { return Ok(SaveDone::Rejected) }
        decision.as_object_mut().ok_or(())?.insert("origin".into(), json!({"kind": "agent-turn-ended", "runId": run_id}));
        write_decision(tx, decision_id, rev, &decision)?;
        defer_if_waiting(tx, run_id, &at)?;
        Ok(SaveDone::Wrote)
    })
}

fn commit_chat_updated(chat_id: &str) -> Result<bool, ()> {
    with_immediate(|tx| {
        append_outbox(tx, "labeo-chat.updated", &json!({"type": "labeo-chat.updated", "chatId": chat_id}))?;
        Ok(true)
    })
}

fn commit_release_workspace(workspace_id: &str) -> Result<bool, ()> {
    let at = js_now();
    with_immediate(|tx| {
        let Some((rev, mut doc)) = read_row(tx, "workspaces", workspace_id)? else { return Ok(false) };
        doc.as_object_mut().ok_or(())?.insert("state".into(), json!({"status": "released", "since": at, "branchKept": false}));
        write_workspace(tx, workspace_id, rev, &doc)?;
        Ok(true)
    })
}

/// `(ok, failed, notify)`. `failed` is a database error. A refused condition is `ok: false` without `failed`.
fn run_run_ask(ask: &RunAsk) -> (bool, bool, Option<Value>) {
    let saved = || json!({});
    let boom = || { eprintln!("run: save failed"); (false, true, None) };
    let done = match ask {
        RunAsk::Bad { .. } => return (false, false, None),
        RunAsk::SaveWorkspace { workspace, .. } => return match commit_workspace(workspace) {
            Ok(true) => (true, false, Some(saved())),
            Ok(false) => (false, false, None),
            Err(()) => boom(),
        },
        RunAsk::StartBlocked { task_id, failure, .. } => return match apply_task_event(task_id, &json!({"type": "start-blocked", "failure": failure})) {
            Ok(true) => (true, false, Some(saved())),
            Ok(false) => (false, false, None),
            Err(()) => boom(),
        },
        RunAsk::Begin { run, .. } => return match commit_run_begin(run) {
            Ok(true) => (true, false, Some(saved())),
            Ok(false) => (false, false, None),
            Err(()) => boom(),
        },
        RunAsk::PrepareFailed { task_id, run_id, failure, .. } => return match commit_prepare_failed(task_id, run_id, failure) {
            Ok(true) => (true, false, Some(saved())),
            Ok(false) => (false, false, None),
            Err(()) => boom(),
        },
        RunAsk::Spawned { run_id, .. } => commit_spawned(run_id),
        RunAsk::SessionRef { run_id, session_ref, .. } => commit_session_ref(run_id, session_ref),
        RunAsk::OpenDecision { decision, .. } => commit_open_decision(decision),
        RunAsk::SessionEnded { run_id, .. } => commit_session_ended(run_id),
        RunAsk::StopWaiting { run_id, .. } => commit_stop_waiting(run_id),
        RunAsk::SetAgent { run_id, agent_id, model, failed_over, .. } => commit_set_agent(run_id, agent_id, model, failed_over.as_ref()),
        RunAsk::Finished { run_id, report, .. } => commit_finished(run_id, report),
        RunAsk::RunFailed { task_id, run_id, attempt, failure, .. } => commit_run_failed(task_id, run_id, *attempt, failure),
        RunAsk::CancelTask { task_id, .. } => commit_cancel_task(task_id),
        RunAsk::CollectFailed { run_id, task_id, run_failure, task_failure, .. } => commit_collect_failed(run_id, task_id, run_failure, task_failure),
        RunAsk::Collected { run_id, task_id, workspace_id, head_sha, usage, result, change_set, .. } => commit_collected(run_id, task_id, workspace_id, head_sha, usage, result, change_set.as_ref()),
        RunAsk::AnswerLive { decision_id, answer, .. } => commit_answer_live(decision_id, answer),
        RunAsk::AnswerTurn { decision_id, answer, .. } => commit_answer_turn(decision_id, answer),
        RunAsk::AnswerRecovery { decision_id, answer, .. } => commit_answer_recovery(decision_id, answer),
        RunAsk::McpPending { decision_id, run_id, task_id, .. } => commit_mcp_pending(decision_id, run_id, task_id),
        RunAsk::ChatUpdated { chat_id, .. } => commit_chat_updated(chat_id).map(|ok| if ok { SaveDone::Wrote } else { SaveDone::Rejected }),
        RunAsk::ReleaseWorkspace { workspace_id, .. } => commit_release_workspace(workspace_id).map(|ok| if ok { SaveDone::Wrote } else { SaveDone::Rejected }),
    };
    match done {
        Ok(SaveDone::Wrote) => (true, false, Some(saved())),
        Ok(SaveDone::Skip) => (true, false, None),
        Ok(SaveDone::Rejected) => (false, false, None),
        Err(()) => boom(),
    }
}

fn is_token(s: &str) -> bool { s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) }

fn utf16_prefix(s: &str, max: usize) -> String {
    let mut units = 0;
    let mut end = 0;
    for (i, ch) in s.char_indices() {
        let n = ch.len_utf16();
        if units + n > max { break; }
        units += n;
        end = i + ch.len_utf8();
    }
    s[..end].to_string()
}

struct NewTask {
    project: String,
    agent: String,
    title: String,
    instruction: String,
    rules: Vec<String>,
    start: bool,
    model: Option<String>,
    effort: Option<String>,
    attachments: Vec<String>,
}

fn optional_text(obj: &serde_json::Map<String, Value>, key: &str) -> Option<Option<String>> {
    match obj.get(key) {
        None | Some(Value::Null) => Some(None),
        Some(Value::String(s)) if is_text(s, 100) => Some(Some(s.clone())),
        _ => None,
    }
}

fn parse_create(v: &Value) -> Option<NewTask> {
    let obj = v.as_object()?;
    const ALLOWED: [&str; 9] = ["projectId", "agentId", "title", "instruction", "ruleSetIds", "start", "model", "effort", "attachments"];
    if obj.keys().any(|k| !ALLOWED.contains(&k.as_str())) { return None; }
    for key in ["projectId", "agentId", "title", "instruction", "ruleSetIds", "start"] {
        if !obj.contains_key(key) { return None; }
    }
    let title = obj.get("title")?.as_str()?;
    let instruction = obj.get("instruction")?.as_str()?;
    if !is_text(title, 200) || instruction.is_empty() || !is_text(instruction, 20_000) { return None; }
    let rules_v = obj.get("ruleSetIds")?.as_array()?;
    if rules_v.len() > 50 { return None; }
    let mut rules = Vec::new();
    for rule in rules_v {
        let s = rule.as_str()?;
        if !is_id(s) { return None; }
        rules.push(s.to_string());
    }
    let attachments = match obj.get("attachments") {
        None => Vec::new(),
        Some(Value::Array(a)) if a.len() <= 10 => {
            let mut out = Vec::new();
            for token in a {
                let s = token.as_str()?;
                if !is_token(s) { return None; }
                out.push(s.to_string());
            }
            out
        }
        _ => return None,
    };
    Some(NewTask {
        project: id_field(obj, "projectId")?, agent: id_field(obj, "agentId")?, title: title.to_string(), instruction: instruction.to_string(),
        rules, start: obj.get("start")?.as_bool()?, model: optional_text(obj, "model")?, effort: optional_text(obj, "effort")?, attachments,
    })
}

fn read_project(tx: &rusqlite::Transaction, id: &str) -> Result<Option<Value>, ()> {
    match tx.query_row("SELECT doc FROM projects WHERE id = ?1", [id], |row| row.get::<_, String>(0)) {
        Ok(raw) => Ok(Some(serde_json::from_str(&raw).map_err(|_| ())?)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(_) => Err(()),
    }
}

fn task_title(title: &str, instruction: &str) -> String {
    let name = js_trim(title);
    if !name.is_empty() { return name.to_string(); }
    utf16_prefix(instruction.split('\n').next().unwrap_or(""), 80)
}

fn insert_created(parsed: &NewTask, instruction: &str) -> Result<Option<String>, ()> {
    let id = uuid_v4()?;
    let at = js_now();
    let id_saved = id.clone();
    with_immediate(|tx| {
        let Some(project) = read_project(tx, &parsed.project)? else { return Ok(None) };
        let project_id = field_str(&project, "id")?.to_string();
        let branch = field_str(&project, "defaultBaseBranch")?.to_string();
        let state = if parsed.start {
            json!({"status": "queued", "since": at, "next": {"kind": "first"}, "notBefore": null})
        } else {
            json!({"status": "draft", "since": at})
        };
        let doc = json!({
            "id": id, "projectId": project_id, "title": task_title(&parsed.title, instruction), "instruction": instruction,
            "agentId": parsed.agent, "model": parsed.model, "effort": parsed.effort, "origin": {"kind": "user"},
            "baseBranch": branch, "extraRuleSetIds": parsed.rules, "retryPolicy": {"maxAttempts": 1, "backoff": {"kind": "none"}, "retryOn": []},
            "priority": "normal", "createdAt": at, "runIds": [], "revision": 1, "state": state,
        });
        let text = serde_json::to_string(&doc).map_err(|_| ())?;
        let status = nested_str(&doc, "state", "status")?;
        saved_bool(tx.execute("INSERT INTO tasks (id, revision, doc, project_id, status) VALUES (?1, 1, ?2, ?3, ?4)", (&id, text, &project_id, status)))?;
        append_outbox(tx, "task.created", &json!({"type": "task.created", "taskId": id, "projectId": project_id}))?;
        Ok(Some(id_saved))
    })
}

fn task_create(request: &Value) -> (Value, Option<Value>) {
    let Some(parsed) = parse_create(request) else { return (invalid_request(), None); };
    let instruction = js_trim(&parsed.instruction).to_string();
    if instruction.is_empty() { return (kind_result("empty"), None); }
    // shortcut: Claude Code and Cursor only, add an agent here when one is registered.
    if !agent_registered(&parsed.agent) { return (kind_result("agent-not-found"), None); }
    match insert_created(&parsed, &instruction) {
        Ok(Some(id)) => (ok_value(json!({"ok": true, "value": id})), Some(json!({"taskId": id, "attachments": parsed.attachments}))),
        Ok(None) => (kind_result("project-not-found"), None),
        Err(()) => (internal_error(), None),
    }
}

fn task_transition_cmd(request: &Value, event_type: &str) -> (Value, Option<Value>) {
    let Some(id) = exact_obj(request, 1).and_then(|obj| id_field(obj, "taskId")) else { return (invalid_request(), None); };
    match apply_task_event(&id, &json!({"type": event_type})) {
        Ok(true) => (ok_value(json!(true)), Some(json!({}))),
        Ok(false) => (ok_value(json!(false)), None),
        Err(()) => (internal_error(), None),
    }
}

/// `None` when this process does not own the channel. A bad body is `invalid-request`, never `None`.
fn try_rust_task(channel: &str, request: &Value) -> Option<(Value, Option<Value>)> {
    Some(match channel {
        "tasks:rename" => task_rename(request),
        "tasks:set-effort" => task_set_effort(request),
        "tasks:set-agent-model" => task_set_agent_model(request),
        "tasks:create" => task_create(request),
        "tasks:start" => task_transition_cmd(request, "start-draft"),
        "tasks:retry" => task_transition_cmd(request, "retry-manually"),
        _ => return None,
    })
}

fn try_rust_read(channel: &str, request: &Value) -> Option<Value> {
    match channel {
        "projects:list" if empty_obj(request) => write_result(read_channel(channel)),
        "ui:prefs" if empty_obj(request) => write_result(with_settings(false, ui_prefs)),
        "recent:list" if empty_obj(request) => write_result(with_settings(false, recent_list)),
        "notifications:list" if empty_obj(request) => write_result(with_settings(false, notification_list)),
        "notifications:counts" if empty_obj(request) => write_result(with_settings(false, notification_counts)),
        "recent:clear" if empty_obj(request) => write_result(with_settings(true, clear_recent).map(|()| json!(true))),
        "ui:set-prefs" => match validate_prefs(request) {
            Some(prefs) => write_result(with_settings(true, |conn| save_prefs(conn, prefs)).map(|()| json!(true))),
            None => Some(invalid_request()),
        },
        "recent:record" => {
            let Some(path) = request.as_object().filter(|obj| obj.len() == 1).and_then(|obj| obj.get("path")).and_then(|p| p.as_str()).filter(|p| is_win_path(p)) else {
                return Some(invalid_request());
            };
            let path = path.to_string();
            write_result(with_settings(true, |conn| record_recent(conn, &path)).map(|()| json!(true)))
        }
        "labeo:menu-invoke" if request.get("id").and_then(|v| v.as_str()) == Some("file.clear-recent") => {
            write_result(with_settings(true, clear_recent).map(|()| json!(true)))
        }
        _ => None,
    }
}

const PREVIEW_LABEL: &str = "preview";

fn preview_parent(app: &AppHandle) -> Option<tauri::Window> {
    if let Some(win) = app.get_window("main") { return Some(win); }
    app.get_webview_window("main").map(|w| w.as_ref().window())
}

fn preview_http_url(raw: &str) -> Option<tauri::Url> {
    let url: tauri::Url = raw.parse().ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

fn preview_num(request: &Value, key: &str) -> Option<f64> {
    request.get(key).and_then(|v| v.as_f64()).filter(|n| n.is_finite())
}

fn preview_bounds(x: f64, y: f64, w: f64, h: f64) -> tauri::Rect {
    tauri::Rect {
        position: LogicalPosition::new(x, y).into(),
        size: LogicalSize::new(w.max(0.0), h.max(0.0)).into(),
    }
}

fn preview_sync(app: &AppHandle, request: &Value) -> Value {
    let Some(url) = request.get("url").and_then(|v| v.as_str()).and_then(preview_http_url) else { return invalid_request() };
    let (Some(x), Some(y), Some(w), Some(h)) = (preview_num(request, "x"), preview_num(request, "y"), preview_num(request, "width"), preview_num(request, "height")) else {
        return invalid_request();
    };
    if let Some(view) = app.get_webview(PREVIEW_LABEL) {
        let same = view.url().ok().is_some_and(|cur| cur.as_str().trim_end_matches('/') == url.as_str().trim_end_matches('/'));
        if !same { if view.navigate(url).is_err() { return internal_error(); } }
        if view.set_bounds(preview_bounds(x, y, w, h)).is_err() { return internal_error(); }
        if view.show().is_err() { return internal_error(); }
        return ok_value(json!(true));
    }
    let Some(parent) = preview_parent(app) else { return internal_error() };
    match parent.add_child(
        tauri::webview::WebviewBuilder::new(PREVIEW_LABEL, WebviewUrl::External(url)),
        LogicalPosition::new(x, y),
        LogicalSize::new(w.max(1.0), h.max(1.0)),
    ) {
        Ok(_) => ok_value(json!(true)),
        Err(_) => internal_error(),
    }
}

fn preview_reload(app: &AppHandle) -> Value {
    let Some(view) = app.get_webview(PREVIEW_LABEL) else { return ok_value(json!(true)) };
    if view.reload().is_ok() { return ok_value(json!(true)); }
    match view.url() {
        Ok(url) if view.navigate(url.clone()).is_ok() => ok_value(json!(true)),
        _ => internal_error(),
    }
}

fn preview_close(app: &AppHandle) -> Value {
    if let Some(view) = app.get_webview(PREVIEW_LABEL) {
        let _ = view.hide();
        if view.close().is_err() { return internal_error(); }
    }
    ok_value(json!(true))
}

fn try_preview(app: &AppHandle, channel: &str, request: &Value) -> Option<Value> {
    match channel {
        "preview:sync" => Some(preview_sync(app, request)),
        "preview:reload" => Some(preview_reload(app)),
        "preview:hide" => Some({
            if let Some(view) = app.get_webview(PREVIEW_LABEL) { let _ = view.hide(); }
            ok_value(json!(true))
        }),
        "preview:close" => Some(preview_close(app)),
        _ => None,
    }
}

#[tauri::command]
async fn labeo_invoke(app: AppHandle, channel: String, request: Value) -> Result<Value, String> {
    if channel.starts_with("labeo:rust-") {
        return Ok(json!({ "ok": false, "error": { "kind": "unknown-channel", "message": "unknown channel" } }));
    }
    if let Some(reply) = terminal::try_handle(&app, &channel, &request) { return Ok(reply); }
    if let Some(reply) = try_preview(&app, &channel, &request) { return Ok(reply); }
    if let Some(reply) = try_rust_read(&channel, &request) { return Ok(reply); }
    if matches!(channel.as_str(), "projects:add" | "projects:chats" | "tasks:rename" | "tasks:set-effort" | "tasks:set-agent-model" | "tasks:create" | "tasks:start" | "tasks:retry") {
        let ch = channel.clone();
        let req = request.clone();
        let sidecar = Arc::clone(&*app.state::<Arc<Sidecar>>());
        let joined = tauri::async_runtime::spawn_blocking(move || {
            if let Some((reply, added)) = try_rust_project(&ch, &req) {
                if let Some(id) = added { notify_outbox(&sidecar, &json!({ "projectId": id })); }
                return Some(reply);
            }
            if let Some((reply, notify)) = try_rust_task(&ch, &req) {
                if let Some(body) = notify {
                    notify_outbox(&sidecar, &body);
                    if matches!(ch.as_str(), "tasks:create" | "tasks:start" | "tasks:retry") { queue_check(&sidecar); }
                }
                return Some(reply);
            }
            None
        }).await;
        match joined {
            Ok(Some(reply)) => return Ok(reply),
            _ => return Ok(internal_error()),
        }
    }
    let sidecar = Arc::clone(&*app.state::<Arc<Sidecar>>());
    let Some(rx) = sidecar.begin(&channel, &request) else { return Ok(internal_error()) };
    match tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or_else(|_| internal_error())).await {
        Ok(v) => Ok(v),
        Err(_) => Ok(internal_error()),
    }
}

struct ChunkGate {
    downloaded: u64,
    total: Option<u64>,
    last_pct: Option<u64>,
    last_at: Option<Instant>,
}

impl ChunkGate {
    fn new() -> Self {
        Self { downloaded: 0, total: None, last_pct: None, last_at: None }
    }

    /// Snapshot to emit, or None when this chunk should be dropped. Emits on the first byte,
    /// when the integer percent moves, or when 100ms have passed.
    fn observe(&mut self, chunk: usize, total: Option<u64>, now: Instant) -> Option<(u64, Option<u64>)> {
        self.downloaded = self.downloaded.saturating_add(chunk as u64);
        if total.is_some() { self.total = total; }
        let pct = self.total.and_then(|t| (t > 0).then_some(self.downloaded.saturating_mul(100) / t));
        let stepped = match (pct, self.last_pct) {
            (Some(p), Some(prev)) => p != prev,
            (Some(_), None) => true,
            _ => false,
        };
        let due = match self.last_at {
            Some(t) => now.duration_since(t) >= Duration::from_millis(100),
            None => true,
        };
        if !stepped && !due { return None; }
        self.last_pct = pct;
        self.last_at = Some(now);
        Some((self.downloaded, self.total))
    }
}

fn notify_update_progress(sidecar: &Sidecar, phase: &str, downloaded: u64, total: Option<u64>) {
    let _ = sidecar.write_line(&json!({
        "updateProgress": { "phase": phase, "downloaded": downloaded, "total": total }
    }));
}

async fn run_update(app: &AppHandle, install: bool) -> Result<Option<String>, String> {
    if install && cfg!(debug_assertions) {
        return Err("development build".into());
    }
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    let Some(update) = update else { return Ok(None) };
    if !install { return Ok(Some(update.version.clone())); }
    // On Windows a successful install exits this process. NSIS /S /R (quiet, from the updater config) relaunches the app.
    let sidecar = Arc::clone(&*app.state::<Arc<Sidecar>>());
    let on_done = Arc::clone(&sidecar);
    let gate = Arc::new(Mutex::new(ChunkGate::new()));
    let gate_done = Arc::clone(&gate);
    update.download_and_install(move |chunk, content_length| {
        let snapshot = gate.lock().expect("progress").observe(chunk, content_length, Instant::now());
        if let Some((downloaded, total)) = snapshot {
            notify_update_progress(&sidecar, "downloading", downloaded, total);
        }
    }, move || {
        let (downloaded, total) = {
            let g = gate_done.lock().expect("progress");
            (g.downloaded, g.total)
        };
        notify_update_progress(&on_done, "installing", downloaded, total);
    }).await.map_err(|e| e.to_string())?;
    Ok(None)
}

fn strip_verbatim_prefix(path: std::path::PathBuf) -> std::path::PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        std::path::PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        std::path::PathBuf::from(rest.to_string())
    } else {
        path
    }
}

fn sidecar_home(app: &AppHandle) -> Option<std::path::PathBuf> {
    if cfg!(debug_assertions) {
        Some(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(".."))
    } else {
        // canonicalize on Windows yields \\?\ (and \\?\UNC\ for a share). Node exits at startup if cwd is that form.
        app.path().resource_dir().ok().map(strip_verbatim_prefix)
    }
}

fn install_tray(app: &AppHandle) {
    let icon_path = if cfg!(debug_assertions) {
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../build/icon.ico")
    } else {
        match app.path().resource_dir() {
            Ok(dir) => dir.join("build").join("icon.ico"),
            Err(e) => { eprintln!("tray: resource dir: {e}"); return; }
        }
    };
    let Ok(icon) = tauri::image::Image::from_path(&icon_path) else {
        eprintln!("tray: icon missing");
        return;
    };
    let Ok(menu) = tray_menu(app, "Nothing running", "Open Labeo Desk", "Quit Labeo Desk") else { return };
    let built = tauri::tray::TrayIconBuilder::with_id("main")
        .icon(icon)
        .tooltip("Labeo · Nothing running")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            let left = matches!(event,
                tauri::tray::TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, button_state: tauri::tray::MouseButtonState::Up, .. }
                | tauri::tray::TrayIconEvent::DoubleClick { button: tauri::tray::MouseButton::Left, .. });
            if left { on_tray_click(tray.app_handle()); }
        })
        .on_menu_event(|app, event| {
            if event.id.as_ref() == "tray-quit" { request_quit(app); }
            else if event.id.as_ref() == "tray-open" { raise_main(app); }
        })
        .build(app);
    if let Ok(tray) = built { app.manage(tray); }
    else { eprintln!("tray: failed to create"); }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| raise_main(app)))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !QUITTING.load(Ordering::SeqCst) && RUNNING.load(Ordering::SeqCst) > 0 {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            install_tray(app.handle());
            app.manage(spawn_sidecar(app.handle().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![labeo_invoke])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                terminal::close_all();
                if let Some(state) = app.try_state::<Arc<Sidecar>>() { state.shutdown(); }
            }
        });
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};
    use super::{append_sidecar_log, backup_if_db, choice_index, file_suffix, js_now, parse_line, resolve_data_root, strip_verbatim_prefix, zoom_factor, ChunkGate, Line};
    use std::path::PathBuf;

    #[test]
    fn strips_verbatim_windows_prefix() {
        assert_eq!(strip_verbatim_prefix(PathBuf::from(r"\\?\C:\Program Files\Labeo")).to_string_lossy(), r"C:\Program Files\Labeo");
        assert_eq!(strip_verbatim_prefix(PathBuf::from(r"\\?\UNC\server\share\Labeo")).to_string_lossy(), r"\\server\share\Labeo");
        assert_eq!(strip_verbatim_prefix(PathBuf::from(r"D:\plain")).to_string_lossy(), r"D:\plain");
    }

    #[test]
    fn appends_sidecar_errors_to_the_daily_log() {
        let dir = std::env::temp_dir().join(format!("labeo-sidecar-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        append_sidecar_log(Some(&dir), "failed to start: boom");
        append_sidecar_log(Some(&dir), "exit 1");
        let text = std::fs::read_to_string(dir.join("logs").join(format!("labeo-{}.log", &js_now()[..10]))).unwrap();
        assert!(text.contains("sidecar: failed to start: boom\n"));
        assert!(text.contains("sidecar: exit 1\n"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_sidecar_lines() {
        assert!(matches!(parse_line(r#"{"id":1,"reply":{"ok":true}}"#), Line::Reply { id: 1, .. }));
        assert!(matches!(parse_line(r#"{"channel":"labeo:events","payload":{}}"#), Line::Event { .. }));
        assert!(matches!(parse_line(r#"{"id":2,"dialog":"pick-files","extensions":["txt"]}"#), Line::Dialog { id: 2, .. }));
        assert!(matches!(parse_line(r#"{"id":3,"dialog":"other"}"#), Line::Unknown));
        assert!(matches!(parse_line(r#"{"channel":"labeo:menu-command","payload":{"kind":"new-chat"}}"#), Line::Event { .. }));
        assert!(matches!(parse_line(r#"{"channel":"labeo:navigate","payload":{"focus":"home"}}"#), Line::Event { .. }));
        assert!(matches!(parse_line(r#"{"channel":"labeo:nope"}"#), Line::Unknown));
        assert!(matches!(parse_line(r#"{"host":"reload"}"#), Line::Host { kind: "reload", .. }));
        assert!(matches!(parse_line(r#"{"host":"eval","script":"document.execCommand(\"undo\")"}"#), Line::Host { kind: "eval", .. }));
        assert!(matches!(parse_line(r#"{"host":"eval"}"#), Line::Unknown));
        assert!(matches!(parse_line(r#"{"host":"explode"}"#), Line::Unknown));
        assert!(matches!(parse_line(r#"{"host":"tray","running":2,"status":"2 running","open":"Open Labeo Desk","quit":"Quit Labeo Desk"}"#), Line::Tray { running: 2, .. }));
        assert!(matches!(parse_line(r#"{"host":"tray"}"#), Line::Unknown));
        assert!(matches!(parse_line(r#"{"channel":"labeo:update-status","payload":{}}"#), Line::Event { .. }));
        assert!(matches!(parse_line(r#"{"channel":"labeo:terminal-run","payload":{"command":"npm run dev","cwd":"C:\\shop","title":null}}"#), Line::Event { .. }));
        assert!(matches!(parse_line(r#"{"id":6,"update":"check"}"#), Line::Update { id: 6, install: false }));
        assert!(matches!(parse_line(r#"{"id":7,"update":"install"}"#), Line::Update { id: 7, install: true }));
        assert!(matches!(parse_line(r#"{"id":8,"update":"nope"}"#), Line::Unknown));
        assert!(matches!(parse_line(r#"{"id":4,"dialog":"message","level":"info","message":"Up to date","buttons":["OK"]}"#), Line::Message { id: 4, .. }));
        assert!(matches!(parse_line(r#"{"id":5,"dialog":"message","level":"nope","message":"x","buttons":["OK"]}"#), Line::Unknown));
        assert!(matches!(parse_line("not json"), Line::Unknown));
        assert!(matches!(parse_line(r#"{"id":9,"secret":"reveal","ref":"ss:x"}"#), Line::Secret(_)));
        assert!(matches!(parse_line(r#"{"id":9,"secret":"nope"}"#), Line::Unknown));
        assert!(matches!(parse_line(r#"{"id":8,"changes":[]}"#), Line::Save { id: 8, .. }));
        assert_eq!(choice_index(&rfd::MessageDialogResult::Ok, &["OK".into()]), 0);
        assert_eq!(choice_index(&rfd::MessageDialogResult::Custom("Update and Restart".into()), &["Update and Restart".into(), "Later".into()]), 0);
        assert_eq!(choice_index(&rfd::MessageDialogResult::Custom("Later".into()), &["Update and Restart".into(), "Later".into()]), 1);
        assert_eq!(choice_index(&rfd::MessageDialogResult::Cancel, &["Update and Restart".into(), "Later".into()]), 1);
        assert!((zoom_factor(0.5) - 1.0954451150103321).abs() < 1e-12);
    }

    #[test]
    fn throttles_download_progress() {
        let t0 = Instant::now();
        let mut gate = ChunkGate::new();
        assert_eq!(gate.observe(10, Some(1000), t0), Some((10, Some(1000))));
        assert_eq!(gate.observe(9, Some(1000), t0), None);
        assert_eq!(gate.observe(1, Some(1000), t0), Some((20, Some(1000))));
        let mut unknown = ChunkGate::new();
        assert!(unknown.observe(10, None, t0).is_some());
        assert!(unknown.observe(10, None, t0 + Duration::from_millis(50)).is_none());
        assert!(unknown.observe(10, None, t0 + Duration::from_millis(100)).is_some());
    }

    #[test]
    fn backs_up_existing_db_and_keeps_five() {
        assert_eq!(resolve_data_root(Some("D:\\x".into()), Some("C:\\Local".into())), Some(PathBuf::from("D:\\x")));
        assert_eq!(resolve_data_root(None, Some("C:\\Local".into())), Some(PathBuf::from("C:\\Local").join(if cfg!(debug_assertions) { "Labeo-Tauri-Dev" } else { "Labeo-Tauri" })));
        assert_eq!(resolve_data_root(Some("".into()), None), None);

        let dir = std::env::temp_dir().join(format!("labeo-backup-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let root = dir.join("root");
        let data = root.join("data");
        std::fs::create_dir_all(&data).unwrap();
        assert!(backup_if_db(&dir.join("empty")).is_ok());

        let db = data.join("labeo.db");
        {
            let writer = rusqlite::Connection::open(&db).unwrap();
            writer.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE t(id INTEGER); INSERT INTO t VALUES (7);").unwrap();
            writer.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true).unwrap();
        }
        let before_db = std::fs::read(&db).unwrap();
        let before_wal = std::fs::read(file_suffix(&db, "-wal")).unwrap();
        let before_shm = std::fs::read(file_suffix(&db, "-shm")).unwrap();
        let backups = data.join("backups");
        std::fs::create_dir_all(&backups).unwrap();
        for i in 1..=5 {
            std::fs::write(backups.join(format!("labeo-20200101-00000{i}.db")), b"old").unwrap();
        }
        std::fs::write(backups.join("labeo.tmp"), b"partial").unwrap();
        std::fs::write(backups.join("notes.txt"), b"keep").unwrap();

        backup_if_db(&root).unwrap();
        assert_eq!(std::fs::read(&db).unwrap(), before_db);
        assert_eq!(std::fs::read(file_suffix(&db, "-wal")).unwrap(), before_wal);
        assert_eq!(std::fs::read(file_suffix(&db, "-shm")).unwrap(), before_shm);

        let names: Vec<_> = std::fs::read_dir(&backups).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("labeo-") && n.ends_with(".db")).collect();
        assert_eq!(names.len(), 5);
        assert!(!backups.join("labeo-20200101-000001.db").exists());
        assert!(backups.join("labeo-20200101-000002.db").exists());
        assert!(!backups.join("labeo.tmp").exists());
        assert_eq!(std::fs::read(backups.join("notes.txt")).unwrap(), b"keep");
        let fresh = names.iter().find(|n| !n.starts_with("labeo-20200101-")).unwrap();
        let copy = rusqlite::Connection::open_with_flags(backups.join(fresh), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(copy.query_row("select id from t", [], |r| r.get::<_, i64>(0)).unwrap(), 7);

        std::fs::write(&db, b"not a database").unwrap();
        assert!(backup_if_db(&root).is_err());
        assert!(!backups.join("labeo.tmp").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn secret_blob_matches_node_and_a_bad_blob_stays() {
        assert_eq!(super::decode_data_key("YQ=="), None);
        let key = super::decode_data_key("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=").unwrap();
        let blob = super::seal_with_nonce(&key, &[9u8; 12], "hello").unwrap();
        let hex: String = blob.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "090909090909090909090909fc25ff3169b9a70c07f91710331a0ef54fe0e8f8d1");
        assert_eq!(super::open_blob(&key, &blob).as_deref(), Some("hello"));
        let mut bad = blob.clone();
        bad[30] ^= 1;
        assert_eq!(super::open_blob(&key, &bad), None);

        let dir = std::env::temp_dir().join(format!("labeo-secret-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("CREATE TABLE secrets (ref TEXT PRIMARY KEY, label TEXT NOT NULL, blob BLOB NOT NULL, created_at TEXT NOT NULL); CREATE TABLE other (id INTEGER); INSERT INTO other VALUES (1);").unwrap();
        super::ss_put(&conn, "ss:1", "pasted", "hello", "2020-01-01T00:00:00.000Z", &key).unwrap();
        super::ss_put(&conn, "ss:2", "other", "stay", "2020-01-01T00:00:00.000Z", &key).unwrap();
        assert_eq!(super::ss_reveal(&conn, "ss:1", &key).as_deref(), Some("hello"));
        let stored: Vec<u8> = conn.query_row("SELECT blob FROM secrets WHERE ref = 'ss:1'", [], |r| r.get(0)).unwrap();
        assert!(stored.windows(5).all(|w| w != b"hello"));
        conn.execute("UPDATE secrets SET blob = X'00' WHERE ref = 'ss:1'", []).unwrap();
        assert_eq!(super::ss_reveal(&conn, "ss:1", &key), None);
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM secrets", [], |r| r.get(0)).unwrap(), 2);
        super::ss_remove(&conn, "ss:1").unwrap();
        assert_eq!(conn.query_row::<String, _, _>("SELECT ref FROM secrets", [], |r| r.get(0)).unwrap(), "ss:2");
        assert_eq!(conn.query_row::<i64, _, _>("SELECT id FROM other", [], |r| r.get(0)).unwrap(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_projects_and_rules_like_node() {
        let dir = std::env::temp_dir().join(format!("labeo-read-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);").unwrap();
        for (id, doc) in [
            ("b", r#"{"id":"b","createdAt":"2020-01-01T00:00:00.000Z","name":"b"}"#),
            ("c", r#"{"id":"c","createdAt":"2021-01-01T00:00:00.000Z","hasGit":false}"#),
            ("a", r#"{"id":"a","createdAt":"2020-01-01T00:00:00.000Z","hasGit":true}"#),
        ] {
            conn.execute("INSERT INTO projects (id, revision, repo_root_key, doc) VALUES (?1, 1, ?1, ?2)", (id, doc)).unwrap();
        }
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let projects = super::read_channel("projects:list").unwrap();
        *super::DATA_ROOT.lock().unwrap() = prev;
        assert_eq!(projects, serde_json::json!([
            {"id":"a","createdAt":"2020-01-01T00:00:00.000Z","hasGit":true},
            {"id":"b","createdAt":"2020-01-01T00:00:00.000Z","name":"b","hasGit":true},
            {"id":"c","createdAt":"2021-01-01T00:00:00.000Z","hasGit":false}
        ]));
        assert!(super::try_rust_read("projects:add", &serde_json::json!({})).is_none());
        assert!(super::try_rust_read("projects:list", &serde_json::json!({"x":1})).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_ui_prefs_and_recent_folders() {
        let dir = std::env::temp_dir().join(format!("labeo-prefs-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let folder = dir.join("Folder");
        std::fs::create_dir_all(dir.join("data")).unwrap();
        std::fs::create_dir_all(&folder).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, doc TEXT NOT NULL); CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);").unwrap();
        conn.execute("INSERT INTO settings (key, doc) VALUES ('agent-auth:x', 'keep')", []).unwrap();
        let loose = folder.display().to_string();
        conn.execute("INSERT INTO projects (id, revision, repo_root_key, doc) VALUES ('loose', 1, 'loose', ?1)", [format!(r#"{{"id":"loose","loose":true,"repoRoot":{}}}"#, serde_json::to_string(&loose).unwrap())]).unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let defaults = super::try_rust_read("ui:prefs", &serde_json::json!({})).unwrap();
        assert_eq!(defaults["value"], serde_json::json!({"theme":"dark","chatWidth":380,"chatHidden":false,"lastProjectId":null,"autoApprovePermissions":false}));
        conn.execute("INSERT INTO settings (key, doc) VALUES ('ui-prefs', ?1)", [r#"{"theme":"light","old":1,"lastModelByAgent":{"a":null}}"#]).unwrap();
        let overlaid = super::try_rust_read("ui:prefs", &serde_json::json!({})).unwrap();
        assert_eq!(overlaid["value"]["theme"], "light");
        assert_eq!(overlaid["value"]["chatWidth"], 380);
        assert_eq!(overlaid["value"]["lastModelByAgent"], serde_json::json!({"a":null}));
        assert!(overlaid["value"].get("old").is_none());
        let invalid = |v: Option<serde_json::Value>| {
            let v = v.expect("invalid-request");
            assert_eq!(v["ok"], false);
            assert_eq!(v["error"]["kind"], "invalid-request");
        };
        let bad = serde_json::json!({"theme":"blue","chatWidth":380,"chatHidden":false,"lastProjectId":null});
        invalid(super::try_rust_read("ui:set-prefs", &bad));
        let set = serde_json::json!({"theme":"system","chatWidth":400,"chatHidden":true,"lastProjectId":"loose","openProjectIds":["loose","kept"]});
        assert_eq!(super::try_rust_read("ui:set-prefs", &set).unwrap()["value"], true);
        let saved: String = conn.query_row("SELECT doc FROM settings WHERE key = 'ui-prefs'", [], |r| r.get(0)).unwrap();
        let saved: serde_json::Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(saved["lastProjectId"], serde_json::Value::Null);
        assert_eq!(saved["openProjectIds"], serde_json::json!(["kept"]));
        assert_eq!(saved["theme"], "system");
        let path = loose.replace('\\', "/");
        assert_eq!(super::try_rust_read("recent:record", &serde_json::json!({"path": path})).unwrap()["value"], true);
        assert_eq!(super::try_rust_read("recent:list", &serde_json::json!({})).unwrap()["value"], serde_json::json!([]));
        conn.execute("DELETE FROM projects WHERE id = 'loose'", []).unwrap();
        let kept = dir.join("kept-dir");
        std::fs::create_dir_all(&kept).unwrap();
        let kept_path = kept.display().to_string();
        assert_eq!(super::try_rust_read("recent:record", &serde_json::json!({"path": kept_path})).unwrap()["value"], true);
        let listed = super::try_rust_read("recent:list", &serde_json::json!({})).unwrap();
        assert_eq!(listed["value"][0]["path"], kept_path);
        assert_eq!(listed["value"][0]["label"], "kept-dir");
        assert_eq!(listed["value"][0]["exists"], true);
        let again = kept_path.replace('\\', "/");
        super::try_rust_read("recent:record", &serde_json::json!({"path": again})).unwrap();
        let listed = super::try_rust_read("recent:list", &serde_json::json!({})).unwrap();
        assert_eq!(listed["value"].as_array().unwrap().len(), 1);
        assert_eq!(super::try_rust_read("labeo:menu-invoke", &serde_json::json!({"id":"file.clear-recent"})).unwrap()["value"], true);
        assert_eq!(super::try_rust_read("recent:list", &serde_json::json!({})).unwrap()["value"], serde_json::json!([]));
        assert!(super::try_rust_read("labeo:menu-invoke", &serde_json::json!({"id":"file.open-folder"})).is_none());
        assert_eq!(conn.query_row::<String, _, _>("SELECT doc FROM settings WHERE key = 'agent-auth:x'", [], |r| r.get(0)).unwrap(), "keep");
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let two = "\u{1F600}\u{1F600}";
        invalid(super::try_rust_read("recent:record", &serde_json::json!({"path": two})));
        invalid(super::try_rust_read("recent:record", &serde_json::json!({"path": "ab"})));
        invalid(super::try_rust_read("recent:record", &serde_json::json!({"path": "abc", "x": 1})));
        assert!(super::is_win_path("\u{1F600}ab"));
        let mut prefs = serde_json::json!({"theme":"dark","chatWidth":320.5,"chatHidden":false,"lastProjectId":null});
        invalid(super::try_rust_read("ui:set-prefs", &prefs));
        prefs["chatWidth"] = serde_json::json!(319);
        invalid(super::try_rust_read("ui:set-prefs", &prefs));
        prefs["chatWidth"] = serde_json::json!(4001);
        invalid(super::try_rust_read("ui:set-prefs", &prefs));
        prefs["chatWidth"] = serde_json::json!(320);
        prefs["lastProjectId"] = serde_json::json!("a\0b");
        invalid(super::try_rust_read("ui:set-prefs", &prefs));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_notifications_like_node() {
        let dir = std::env::temp_dir().join(format!("labeo-notify-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("CREATE TABLE notifications (id TEXT PRIMARY KEY, source_key TEXT NOT NULL, task_id TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT, toast TEXT NOT NULL, doc TEXT NOT NULL); CREATE TABLE decisions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, doc TEXT NOT NULL);").unwrap();
        let doc = |id: &str, extra: &str| format!(r#"{{"id":"{id}","taskId":"t1","title":"keep","readAt":"from-doc"{extra}}}"#);
        for (id, task, at, read) in [("old-a", "t1", "2020-01-01T00:00:00.000Z", None::<&str>), ("new", "t2", "2021-01-01T00:00:00.000Z", Some("2021-02-01T00:00:00.000Z")), ("old-b", "t1", "2020-01-01T00:00:00.000Z", None)] {
            let body = if id == "old-a" { doc(id, r#","actions":[1],"toast":"x""#) } else { doc(id, "") };
            conn.execute("INSERT INTO notifications (id, source_key, task_id, created_at, read_at, toast, doc) VALUES (?1, ?1, ?2, ?3, ?4, 'none', ?5)", (id, task, at, read, body)).unwrap();
        }
        for (id, state, task) in [("d1", "open", "t1"), ("d2", "open", "t1"), ("d3", "open", "t9"), ("d4", "closed", "t3")] {
            conn.execute("INSERT INTO decisions (id, revision, state, doc) VALUES (?1, 1, ?2, ?3)", (id, state, format!(r#"{{"taskId":"{task}"}}"#))).unwrap();
        }
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let list = super::try_rust_read("notifications:list", &serde_json::json!({})).unwrap();
        assert_eq!(list["ok"], true);
        assert_eq!(list["value"], serde_json::json!([
            {"id":"new","taskId":"t1","title":"keep","readAt":"2021-02-01T00:00:00.000Z"},
            {"id":"old-b","taskId":"t1","title":"keep","readAt":null},
            {"id":"old-a","taskId":"t1","title":"keep","readAt":null}
        ]));
        let counts = super::try_rust_read("notifications:counts", &serde_json::json!({})).unwrap();
        assert_eq!(counts["value"]["unread"], 2);
        assert_eq!(counts["value"]["unreadByTask"], serde_json::json!({"t1":2}));
        assert_eq!(counts["value"]["tasksNeedingYou"], 2);
        for i in 0..200 {
            conn.execute("INSERT INTO notifications (id, source_key, task_id, created_at, read_at, toast, doc) VALUES (?1, ?1, 't1', '2099-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', 'none', ?2)", (format!("x{i:03}"), format!(r#"{{"id":"x{i:03}","title":"x"}}"#))).unwrap();
        }
        let capped = super::try_rust_read("notifications:list", &serde_json::json!({})).unwrap();
        let rows = capped["value"].as_array().unwrap();
        assert_eq!(rows.len(), 200);
        assert_eq!(rows[0]["id"], "x199");
        assert_eq!(rows[199]["id"], "x000");
        conn.execute("UPDATE notifications SET doc = '{' WHERE id = 'x000'", []).unwrap();
        assert_eq!(super::try_rust_read("notifications:list", &serde_json::json!({})).unwrap()["error"]["kind"], "internal");
        conn.execute("UPDATE decisions SET doc = '{' WHERE id = 'd1'", []).unwrap();
        assert_eq!(super::try_rust_read("notifications:counts", &serde_json::json!({})).unwrap()["error"]["kind"], "internal");
        assert!(super::try_rust_read("notifications:list", &serde_json::json!({"x":1})).is_none());
        assert!(super::try_rust_read("notifications:mark-read", &serde_json::json!({})).is_none());
        assert!(super::try_rust_read("usage:summary", &serde_json::json!({})).is_none());
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saves_projects_in_rust() {
        assert_eq!(super::js_iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(super::js_iso(86_400_000), "1970-01-02T00:00:00.000Z");
        assert_eq!(super::js_iso(1_577_836_800_000), "2020-01-01T00:00:00.000Z");
        let dir = std::env::temp_dir().join(format!("labeo-proj-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let shop = dir.join("Shop");
        std::fs::create_dir_all(dir.join("data")).unwrap();
        std::fs::create_dir_all(&shop).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL UNIQUE, doc TEXT NOT NULL); CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);").unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let real = super::resolve_dir(&shop.display().to_string()).unwrap();
        let weird = format!("{}\\", real.to_ascii_uppercase());
        let (reply, added) = super::try_rust_project("projects:add", &serde_json::json!({"path": weird})).unwrap();
        let id = added.unwrap();
        assert_eq!(reply["ok"], true);
        assert_eq!(reply["value"]["ok"], true);
        assert_eq!(reply["value"]["value"]["id"], id);
        let (rev, key, raw): (i64, String, String) = conn.query_row("SELECT revision, repo_root_key, doc FROM projects WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        let doc: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(rev, 1);
        assert_eq!(key, super::norm_path(&real));
        assert_eq!(doc["id"], id);
        assert_eq!(doc["name"], super::base_name(&real));
        assert_eq!(doc["repoRoot"], real);
        assert!(!real.starts_with(r"\\?\"));
        assert_eq!(doc["hasGit"], false);
        assert_eq!(doc["defaultBaseBranch"], "main");
        assert_eq!(doc["ruleSetIds"], serde_json::json!([]));
        assert_eq!(doc["workspaceSetup"], serde_json::json!({"copyIgnoredFiles": [], "setupCommand": null}));
        assert_eq!(doc["preview"], serde_json::json!({"kind": "none"}));
        let at = doc["createdAt"].as_str().unwrap();
        assert_eq!(at.len(), 24);
        assert_eq!(at.as_bytes()[19], b'.');
        assert!(at.ends_with('Z'));
        assert!(doc.get("loose").is_none());
        assert_eq!(reply["value"]["value"], doc);
        let (at, raw): (String, String) = conn.query_row("SELECT at, event FROM outbox WHERE type = 'project.added'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let ev: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(ev, serde_json::json!({"type": "project.added", "projectId": id}));
        assert_eq!(at.len(), 24);
        assert!(at.ends_with('Z'));
        let (again, added) = super::try_rust_project("projects:add", &serde_json::json!({"path": weird.replace('\\', "/")})).unwrap();
        assert!(added.is_none());
        assert_eq!(again["value"], serde_json::json!({"ok": false, "error": {"kind": "already-added", "projectId": id}}));
        assert_eq!(conn.query_row::<i64, _, _>("SELECT revision FROM projects WHERE id = ?1", [&id], |r| r.get(0)).unwrap(), 1);
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM outbox", [], |r| r.get(0)).unwrap(), 1);
        let chats = dir.join("chats");
        std::fs::create_dir_all(&chats).unwrap();
        let (first, added) = super::try_rust_project("projects:add", &serde_json::json!({"path": chats.display().to_string()})).unwrap();
        let chat_id = added.unwrap();
        assert_eq!(first["value"]["value"].get("loose"), None);
        let (chat, added) = super::try_rust_project("projects:chats", &serde_json::json!({})).unwrap();
        assert!(added.is_none());
        assert_eq!(chat["ok"], true);
        assert_eq!(chat["value"]["id"], chat_id);
        assert_eq!(chat["value"]["loose"], true);
        let (rev, raw): (i64, String) = conn.query_row("SELECT revision, doc FROM projects WHERE id = ?1", [&chat_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let stored: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(rev, 2);
        assert_eq!(stored["loose"], true);
        assert_eq!(chat["value"], stored);
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM outbox", [], |r| r.get(0)).unwrap(), 2);
        let before: i64 = conn.query_row("SELECT count(*) FROM projects", [], |r| r.get(0)).unwrap();
        for (ch, req) in [
            ("projects:add", serde_json::json!({})),
            ("projects:add", serde_json::json!({"path": 7})),
            ("projects:add", serde_json::json!({"path": "C:\\ok", "x": 1})),
            ("projects:add", serde_json::json!("C:\\ok")),
            ("projects:chats", serde_json::json!({"x": 1})),
            ("projects:chats", serde_json::json!([])),
        ] {
            let (reply, added) = super::try_rust_project(ch, &req).expect(ch);
            assert!(added.is_none());
            assert_eq!(reply["ok"], false);
            assert_eq!(reply["error"]["kind"], "invalid-request");
        }
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM projects", [], |r| r.get(0)).unwrap(), before);
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saves_a_change_list_in_one_transaction() {
        let dir = std::env::temp_dir().join(format!("labeo-save-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("
            CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);
            INSERT INTO projects (id, revision, repo_root_key, doc) VALUES ('p', 1, 'p', '{}');
        ").unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let task = serde_json::json!({"id":"t1","projectId":"p","title":"a","state":{"status":"queued"}});
        let updated = serde_json::json!({"id":"t1","projectId":"p","title":"b","state":{"status":"running"}});
        let at = "2020-01-01T00:00:00.000Z";
        assert!(matches!(super::apply_changes(&serde_json::json!([
            {"kind":"put","table":"tasks","id":"t1","entity":task,"expectedRevision":null},
            {"kind":"put","table":"tasks","id":"t1","entity":updated,"expectedRevision":1},
            {"kind":"event","id":"e1","at":at,"event":{"type":"task.created","taskId":"t1","projectId":"p"}}
        ])), super::SaveResult::Saved));
        let (rev, project_id, status, raw): (i64, String, String, String) = conn.query_row("SELECT revision, project_id, status, doc FROM tasks WHERE id = 't1'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap();
        assert_eq!(rev, 2);
        assert_eq!(project_id, "p");
        assert_eq!(status, "running");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&raw).unwrap()["title"], "b");
        let (id, stored_at, kind, event): (String, String, String, String) = conn.query_row("SELECT id, at, type, event FROM outbox", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap();
        assert_eq!(id, "e1");
        assert_eq!(stored_at, at);
        assert_eq!(kind, "task.created");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&event).unwrap()["taskId"], "t1");
        let fresh = serde_json::json!({"id":"t2","projectId":"p","state":{"status":"queued"}});
        assert!(matches!(super::apply_changes(&serde_json::json!([
            {"kind":"put","table":"tasks","id":"t2","entity":fresh,"expectedRevision":null},
            {"kind":"put","table":"tasks","id":"t1","entity":updated,"expectedRevision":1},
            {"kind":"event","id":"e2","at":at,"event":{"type":"task.created","taskId":"t2"}}
        ])), super::SaveResult::Stale));
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM tasks", [], |r| r.get(0)).unwrap(), 1);
        assert_eq!(conn.query_row::<i64, _, _>("SELECT revision FROM tasks WHERE id = 't1'", [], |r| r.get(0)).unwrap(), 2);
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM outbox", [], |r| r.get(0)).unwrap(), 1);
        assert!(matches!(super::apply_changes(&serde_json::json!([
            {"kind":"put","table":"projects","id":"x","entity":{"id":"x"},"expectedRevision":null}
        ])), super::SaveResult::Failed));
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM projects", [], |r| r.get(0)).unwrap(), 1);
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn renames_a_task_with_its_event() {
        let dir = std::env::temp_dir().join(format!("labeo-rename-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("
            CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);
            INSERT INTO projects (id, revision, repo_root_key, doc) VALUES ('p', 1, 'p', '{}');
        ").unwrap();
        let doc = serde_json::json!({"id":"t1","projectId":"p","title":"old","revision":4,"state":{"status":"draft"},"runIds":[]});
        conn.execute("INSERT INTO tasks (id, revision, project_id, status, doc) VALUES ('t1', 4, 'p', 'draft', ?1)", [doc.to_string()]).unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let (reply, saved) = super::try_rust_task("tasks:rename", &serde_json::json!({"taskId":"t1","title":"  New name  "})).unwrap();
        assert!(saved.is_some());
        assert_eq!(reply, serde_json::json!({"ok": true, "value": true}));
        let (rev, raw): (i64, String) = conn.query_row("SELECT revision, doc FROM tasks WHERE id = 't1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let stored: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(rev, 5);
        assert_eq!(stored["title"], "New name");
        assert_eq!(stored["revision"], 5);
        assert_eq!(stored["state"]["status"], "draft");
        let (kind, event): (String, String) = conn.query_row("SELECT type, event FROM outbox", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(kind, "task.renamed");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&event).unwrap(), serde_json::json!({"type":"task.renamed","taskId":"t1"}));
        let (missing, saved) = super::try_rust_task("tasks:rename", &serde_json::json!({"taskId":"gone","title":"Nope"})).unwrap();
        assert!(saved.is_none());
        assert_eq!(missing, serde_json::json!({"ok": true, "value": false}));
        assert_eq!(conn.query_row::<i64, _, _>("SELECT revision FROM tasks WHERE id = 't1'", [], |r| r.get(0)).unwrap(), 5);
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM outbox", [], |r| r.get(0)).unwrap(), 1);
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn starts_a_draft_and_leaves_a_cancelled_task() {
        let dir = std::env::temp_dir().join(format!("labeo-start-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("
            CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);
            INSERT INTO projects (id, revision, repo_root_key, doc) VALUES ('p', 1, 'p', '{}');
        ").unwrap();
        let draft = serde_json::json!({"id":"t1","projectId":"p","title":"Draft","revision":4,"runIds":[],"state":{"status":"draft","since":"2020-01-01T00:00:00.000Z"}});
        let cancelled = serde_json::json!({"id":"t2","projectId":"p","title":"Gone","revision":1,"runIds":[],"state":{"status":"cancelled","since":"2020-01-01T00:00:00.000Z","by":"user","reason":"cancelled-by-user"}});
        conn.execute("INSERT INTO tasks (id, revision, project_id, status, doc) VALUES ('t1', 4, 'p', 'draft', ?1)", [draft.to_string()]).unwrap();
        conn.execute("INSERT INTO tasks (id, revision, project_id, status, doc) VALUES ('t2', 1, 'p', 'cancelled', ?1)", [cancelled.to_string()]).unwrap();
        let kept: String = conn.query_row("SELECT doc FROM tasks WHERE id = 't2'", [], |r| r.get(0)).unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        assert!(matches!(super::parse_line(r#"{"id":1,"task":"cancel-idle","taskId":"t1"}"#), super::Line::Task(_)));
        let (bad, notify) = super::try_rust_task("tasks:start", &serde_json::json!({})).unwrap();
        assert!(notify.is_none());
        assert_eq!(bad["error"]["kind"], "invalid-request");
        let (reply, notify) = super::try_rust_task("tasks:start", &serde_json::json!({"taskId":"t1"})).unwrap();
        assert!(notify.is_some());
        assert_eq!(reply, serde_json::json!({"ok": true, "value": true}));
        let (rev, status, raw): (i64, String, String) = conn.query_row("SELECT revision, status, doc FROM tasks WHERE id = 't1'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        let stored: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(rev, 5);
        assert_eq!(status, "queued");
        assert_eq!(stored["revision"], 5);
        assert_eq!(stored["state"]["status"], "queued");
        assert_eq!(stored["state"]["next"], serde_json::json!({"kind": "first"}));
        assert_eq!(stored["state"]["notBefore"], serde_json::Value::Null);
        let (kind, event): (String, String) = conn.query_row("SELECT type, event FROM outbox", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let event: serde_json::Value = serde_json::from_str(&event).unwrap();
        assert_eq!(kind, "task.transitioned");
        assert_eq!(event["type"], "task.transitioned");
        assert_eq!(event["taskId"], "t1");
        assert_eq!(event["from"], "draft");
        assert_eq!(event["to"], stored["state"]);
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM outbox", [], |r| r.get(0)).unwrap(), 1);
        let (reply, notify) = super::try_rust_task("tasks:start", &serde_json::json!({"taskId":"t2"})).unwrap();
        assert!(notify.is_none());
        assert_eq!(reply, serde_json::json!({"ok": true, "value": false}));
        assert_eq!(conn.query_row::<String, _, _>("SELECT doc FROM tasks WHERE id = 't2'", [], |r| r.get(0)).unwrap(), kept);
        assert_eq!(conn.query_row::<i64, _, _>("SELECT revision FROM tasks WHERE id = 't2'", [], |r| r.get(0)).unwrap(), 1);
        assert_eq!(conn.query_row::<String, _, _>("SELECT status FROM tasks WHERE id = 't2'", [], |r| r.get(0)).unwrap(), "cancelled");
        assert_eq!(conn.query_row::<i64, _, _>("SELECT count(*) FROM outbox", [], |r| r.get(0)).unwrap(), 1);
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn picks_three_oldest_queued_tasks() {
        use std::collections::HashSet;
        assert_eq!(super::schedule::parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(super::schedule::parse_iso_ms("2020-01-01T00:00:00.000Z"), Some(1_577_836_800_000));
        let now = super::schedule::parse_iso_ms("2020-06-01T00:00:00.000Z").unwrap();
        let task = |id: &str, since: &str, not_before: serde_json::Value| serde_json::json!({
            "id": id, "state": { "status": "queued", "since": since, "notBefore": not_before }
        });
        let docs = vec![
            task("future", "2018-01-01T00:00:00.000Z", serde_json::json!("2099-01-01T00:00:00.000Z")),
            task("due", "2019-01-01T00:00:00.000Z", serde_json::json!("2020-06-01T00:00:00.000Z")),
            task("a", "2020-01-01T00:00:00.000Z", serde_json::Value::Null),
            task("b", "2020-01-02T00:00:00.000Z", serde_json::Value::Null),
            task("c", "2020-01-03T00:00:00.000Z", serde_json::Value::Null),
            task("d", "2020-01-04T00:00:00.000Z", serde_json::Value::Null),
        ];
        let none = HashSet::new();
        assert_eq!(super::schedule::pick_queued(&docs, &none, now, 3), vec!["due", "a", "b"]);
        let mut running = HashSet::new();
        running.insert("due".to_string());
        let picked = super::schedule::pick_queued(&docs, &running, now, 3);
        assert_eq!(picked, vec!["a", "b"]);
        assert!(!picked.iter().any(|id| id == "due" || id == "future" || id == "d"));
    }

    #[test]
    fn recovers_a_running_run_into_a_decision() {
        let dir = std::env::temp_dir().join(format!("labeo-recover-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("
            CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE runs (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE workspaces (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE decisions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);
            INSERT INTO projects (id, revision, repo_root_key, doc) VALUES ('p', 1, 'p', '{}');
        ").unwrap();
        let task = serde_json::json!({"id":"t1","projectId":"p","agentId":"claude-code","revision":1,"state":{"status":"running","since":"2020-01-01T00:00:00.000Z","runId":"r1","workspaceId":"w1"}});
        let run = serde_json::json!({"id":"r1","taskId":"t1","workspaceId":"w1","startedWith":{"capabilities":{"resumeSession":"yes"}},"state":{"status":"running","since":"2020-01-01T00:00:00.000Z","pid":4,"sessionRef":"sess-1","lastEventAt":"2020-01-01T00:00:00.000Z"}});
        let ws = serde_json::json!({"id":"w1","taskId":"t1","baseSha":"base","state":{"status":"in-use","since":"2020-01-01T00:00:00.000Z","headSha":"old"}});
        let live = serde_json::json!({"id":"d-live","taskId":"t1","origin":{"kind":"agent-live","runId":"r1","token":"tok"},"prompt":{"kind":"permission","tool":"Bash","detail":"x","agentRationale":null},"explanation":null,"status":{"state":"open"},"createdAt":"2020-01-01T00:00:00.000Z"});
        let keep = serde_json::json!({"id":"d-keep","taskId":"t1","origin":{"kind":"agent-turn-ended","runId":"r9"},"prompt":{"kind":"question","text":"q","suggestedAnswers":[]},"explanation":null,"status":{"state":"open"},"createdAt":"2020-01-01T00:00:00.000Z"});
        conn.execute("INSERT INTO tasks (id, revision, project_id, status, doc) VALUES ('t1', 1, 'p', 'running', ?1)", [task.to_string()]).unwrap();
        conn.execute("INSERT INTO runs (id, revision, task_id, status, doc) VALUES ('r1', 1, 't1', 'running', ?1)", [run.to_string()]).unwrap();
        conn.execute("INSERT INTO workspaces (id, revision, doc) VALUES ('w1', 1, ?1)", [ws.to_string()]).unwrap();
        conn.execute("INSERT INTO decisions (id, revision, state, doc) VALUES ('d-live', 1, 'open', ?1)", [live.to_string()]).unwrap();
        conn.execute("INSERT INTO decisions (id, revision, state, doc) VALUES ('d-keep', 1, 'open', ?1)", [keep.to_string()]).unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let mut asked = false;
        super::recover_with(&mut |doc, run_id| {
            asked = true;
            assert_eq!(doc["id"], "w1");
            assert_eq!(run_id, "r1");
            super::Checkpoint { ok: true, head: Some("ckpt:t1".into()), changed: true }
        }).unwrap();
        assert!(asked);
        let (run_status, raw): (String, String) = conn.query_row("SELECT status, doc FROM runs WHERE id = 'r1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let run: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(run_status, "interrupted");
        assert_eq!(run["state"]["status"], "interrupted");
        assert_eq!(run["state"]["lastActiveStatus"], "running");
        assert_eq!(run["state"]["sessionRef"], "sess-1");
        assert!(run["state"].get("pid").is_none());
        let (task_status, raw): (String, String) = conn.query_row("SELECT status, doc FROM tasks WHERE id = 't1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let task: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(task_status, "needs-decision");
        assert_eq!(task["state"]["status"], "needs-decision");
        assert_eq!(task["state"]["decisionKind"], "recovery");
        assert_eq!(task["revision"], 3);
        let decision_id = task["state"]["decisionId"].as_str().unwrap();
        let (state, raw): (String, String) = conn.query_row("SELECT state, doc FROM decisions WHERE id = ?1", [decision_id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let decision: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(state, "open");
        assert_eq!(decision["origin"]["kind"], "system");
        assert_eq!(decision["prompt"]["kind"], "recovery");
        assert_eq!(decision["prompt"]["interruptedRunId"], "r1");
        assert_eq!(decision["prompt"]["canResumeSession"], true);
        assert_eq!(decision["prompt"]["hasPartialChanges"], true);
        let (voided, raw): (String, String) = conn.query_row("SELECT state, doc FROM decisions WHERE id = 'd-live'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let voided_doc: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(voided, "void");
        assert_eq!(voided_doc["status"]["reason"], "superseded");
        assert_eq!(conn.query_row::<String, _, _>("SELECT state FROM decisions WHERE id = 'd-keep'", [], |r| r.get(0)).unwrap(), "open");
        let ws: String = conn.query_row("SELECT doc FROM workspaces WHERE id = 'w1'", [], |r| r.get(0)).unwrap();
        let ws: serde_json::Value = serde_json::from_str(&ws).unwrap();
        assert_eq!(ws["state"]["status"], "ready");
        assert_eq!(ws["state"]["headSha"], "ckpt:t1");
        let (kind, event): (String, String) = conn.query_row("SELECT type, event FROM outbox WHERE type = 'app.recovered'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(kind, "app.recovered");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&event).unwrap(), serde_json::json!({"type":"app.recovered","interruptedRunIds":["r1"]}));
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn begins_a_queued_run_and_keeps_prepare_rules() {
        let dir = std::env::temp_dir().join(format!("labeo-begin-run-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("
            CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE runs (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);
            INSERT INTO projects (id, revision, repo_root_key, doc) VALUES ('p', 1, 'p', '{}');
        ").unwrap();
        let since = "2020-01-02T00:00:00.000Z";
        let task = serde_json::json!({"id":"t1","projectId":"p","title":"Q","revision":4,"agentId":"claude-code","agentSwitch":{"from":"cursor-cli"},"runIds":[],"state":{"status":"queued","since":"2020-01-01T00:00:00.000Z","next":{"kind":"first"},"notBefore":null}});
        conn.execute("INSERT INTO tasks (id, revision, project_id, status, doc) VALUES ('t1', 4, 'p', 'queued', ?1)", [task.to_string()]).unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let record = serde_json::json!({"id":"r1","taskId":"t1","agentId":"claude-code","sequence":1,"purpose":"first","workspaceId":"w1","state":{"status":"preparing","since":since}});
        assert!(super::commit_run_begin(&record).unwrap());
        let (rev, status, raw): (i64, String, String) = conn.query_row("SELECT revision, status, doc FROM runs WHERE id = 'r1'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(rev, 1);
        assert_eq!(status, "preparing");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&raw).unwrap(), record);
        let (trev, tstatus, raw): (i64, String, String) = conn.query_row("SELECT revision, status, doc FROM tasks WHERE id = 't1'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        let stored: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(trev, 6);
        assert_eq!(tstatus, "running");
        assert_eq!(stored["revision"], 6);
        assert_eq!(stored["runIds"], serde_json::json!(["r1"]));
        assert!(stored.get("agentSwitch").is_none());
        assert_eq!(stored["state"], serde_json::json!({"status":"running","since":since,"runId":"r1","workspaceId":"w1"}));
        let events: Vec<(String, String)> = {
            let mut stmt = conn.prepare("SELECT type, event FROM outbox ORDER BY sequence").unwrap();
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(events.len(), 2);
        let run_ev: serde_json::Value = serde_json::from_str(&events[0].1).unwrap();
        let task_ev: serde_json::Value = serde_json::from_str(&events[1].1).unwrap();
        assert_eq!(events[0].0, "run.transitioned");
        assert_eq!(run_ev, serde_json::json!({"type":"run.transitioned","runId":"r1","taskId":"t1","from":null,"to":{"status":"preparing","since":since}}));
        assert_eq!(events[1].0, "task.transitioned");
        assert_eq!(task_ev["type"], "task.transitioned");
        assert_eq!(task_ev["from"], "queued");
        assert_eq!(task_ev["to"], stored["state"]);
        let preparing = serde_json::json!({"status":"preparing","since":"2020-01-01T00:00:00.000Z"});
        let failure = serde_json::json!({"kind":"protocol-error","message":"mcp"});
        let failed = super::run_life::reduce_run(&preparing, &serde_json::json!({"type":"prepare-failed","failure":failure}), since).unwrap();
        assert_eq!(failed, serde_json::json!({"status":"failed","since":since,"failure":failure,"sessionRef":null,"usage":null}));
        assert!(super::run_life::reduce_run(&preparing, &serde_json::json!({"type":"finished","report":{"outcome":{"kind":"completed"},"sessionRef":null,"usage":null}}), since).is_err());
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn runs_a_decision_and_collects_a_change() {
        let dir = std::env::temp_dir().join(format!("labeo-run-progress-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("
            CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE runs (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE workspaces (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE decisions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE change_sets (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);
            INSERT INTO projects (id, revision, repo_root_key, doc) VALUES ('p', 1, 'p', '{}');
        ").unwrap();
        let task = serde_json::json!({"id":"t1","projectId":"p","revision":1,"state":{"status":"running","since":"2020-01-01T00:00:00.000Z","runId":"r1","workspaceId":"w1"}});
        let run = serde_json::json!({"id":"r1","taskId":"t1","workspaceId":"w1","state":{"status":"preparing","since":"2020-01-01T00:00:00.000Z"}});
        let ws = serde_json::json!({"id":"w1","taskId":"t1","state":{"status":"in-use","since":"2020-01-01T00:00:00.000Z","headSha":"old"}});
        conn.execute("INSERT INTO tasks (id, revision, project_id, status, doc) VALUES ('t1', 1, 'p', 'running', ?1)", [task.to_string()]).unwrap();
        conn.execute("INSERT INTO runs (id, revision, task_id, status, doc) VALUES ('r1', 1, 't1', 'preparing', ?1)", [run.to_string()]).unwrap();
        conn.execute("INSERT INTO workspaces (id, revision, doc) VALUES ('w1', 1, ?1)", [ws.to_string()]).unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        assert!(matches!(super::commit_spawned("r1"), Ok(super::SaveDone::Wrote)));
        let run = doc(&conn, "runs", "r1");
        assert_eq!(run.0, "running");
        assert_eq!(run.1["state"]["status"], "running");
        assert_eq!(run.1["state"]["pid"], -1);
        assert!(run.1["state"]["sessionRef"].is_null());
        let decision = serde_json::json!({"id":"d1","taskId":"t1","origin":{"kind":"agent-live","runId":"r1","token":"tok"},"prompt":{"kind":"permission","tool":"Bash","detail":"ls","agentRationale":null},"explanation":null,"status":{"state":"open"},"createdAt":"2020-01-01T00:00:00.000Z"});
        assert!(matches!(super::commit_open_decision(&decision), Ok(super::SaveDone::Wrote)));
        let run = doc(&conn, "runs", "r1");
        let task = doc(&conn, "tasks", "t1");
        assert_eq!(run.0, "awaiting-input");
        assert_eq!(run.1["state"]["decisionId"], "d1");
        assert_eq!(task.0, "needs-decision");
        assert_eq!(task.1["state"]["decisionId"], "d1");
        assert_eq!(task.1["state"]["waitingRunId"], "r1");
        let answer = serde_json::json!({"kind":"permission","allow":true});
        assert!(matches!(super::commit_answer_live("d1", &answer), Ok(super::SaveDone::Wrote)));
        let (state, raw): (String, String) = conn.query_row("SELECT state, doc FROM decisions WHERE id = 'd1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let answered: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(state, "answered");
        assert_eq!(answered["status"]["state"], "answered");
        assert_eq!(answered["status"]["answer"], answer);
        let run = doc(&conn, "runs", "r1");
        assert_eq!(run.0, "running");
        assert_eq!(run.1["state"]["status"], "running");
        let report = serde_json::json!({"outcome":{"kind":"completed"},"sessionRef":null,"finalMessage":null,"usage":null,"claimedTouchedPaths":[]});
        assert!(matches!(super::commit_finished("r1", &report), Ok(super::SaveDone::Wrote)));
        assert_eq!(doc(&conn, "runs", "r1").0, "collecting");
        let change_set = serde_json::json!({"id":"c1","taskId":"t1","runId":"r1","from":"old","to":"sha2","files":[{"kind":"modified","path":"a.txt"}]});
        let result = serde_json::json!({"kind":"changes","changeSetId":"c1"});
        assert!(matches!(super::commit_collected("r1", "t1", "w1", "sha2", &serde_json::Value::Null, &result, Some(&change_set)), Ok(super::SaveDone::Wrote)));
        let stored: String = conn.query_row("SELECT doc FROM change_sets WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<serde_json::Value>(&stored).unwrap(), change_set);
        let (kind, event): (String, String) = conn.query_row("SELECT type, event FROM outbox WHERE type = 'changeset.created'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(kind, "changeset.created");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&event).unwrap()["changeSetId"], "c1");
        let run = doc(&conn, "runs", "r1");
        let task = doc(&conn, "tasks", "t1");
        assert_eq!(run.0, "succeeded");
        assert_eq!(run.1["state"]["status"], "succeeded");
        assert_eq!(run.1["state"]["result"], result);
        assert!(run.1["state"]["sessionRef"].is_null());
        assert!(run.1["state"]["usage"].is_null());
        assert_eq!(task.0, "review");
        assert_eq!(task.1["state"], serde_json::json!({"status":"review","since":task.1["state"]["since"],"workspaceId":"w1","changeSetId":"c1"}));
        let ws = doc_only(&conn, "w1");
        assert_eq!(ws["state"]["status"], "ready");
        assert_eq!(ws["state"]["headSha"], "sha2");
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saves_a_chat_event_a_child_and_releases_a_workspace() {
        let dir = std::env::temp_dir().join(format!("labeo-chat-save-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("data")).unwrap();
        let conn = rusqlite::Connection::open(dir.join("data").join("labeo.db")).unwrap();
        conn.execute_batch("
            CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE tasks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE workspaces (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL);
            CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, event TEXT NOT NULL);
            INSERT INTO projects (id, revision, repo_root_key, doc) VALUES ('p', 1, 'p', '{\"id\":\"p\",\"defaultBaseBranch\":\"main\"}');
        ").unwrap();
        let task = serde_json::json!({"id":"t1","projectId":"p","model":"composer-2","effort":"high","revision":1,"runIds":[],"state":{"status":"review","since":"2020-01-01T00:00:00.000Z","workspaceId":"w1"}});
        let ws = serde_json::json!({"id":"w1","taskId":"t1","state":{"status":"in-use","since":"2020-01-01T00:00:00.000Z","headSha":"old"}});
        conn.execute("INSERT INTO tasks (id, revision, project_id, status, doc) VALUES ('t1', 1, 'p', 'review', ?1)", [task.to_string()]).unwrap();
        conn.execute("INSERT INTO workspaces (id, revision, doc) VALUES ('w1', 1, ?1)", [ws.to_string()]).unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        assert!(matches!(super::commit_chat_updated("c1"), Ok(true)));
        let (kind, event): (String, String) = conn.query_row("SELECT type, event FROM outbox WHERE type = 'labeo-chat.updated'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(kind, "labeo-chat.updated");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&event).unwrap(), serde_json::json!({"type":"labeo-chat.updated","chatId":"c1"}));
        let request = serde_json::json!({"projectId":"p","agentId":"claude-code","title":"child","instruction":"do the thing","ruleSetIds":[],"start":true});
        let (reply, _) = super::task_create(&request);
        let id = reply["value"]["value"].as_str().unwrap();
        let (status, raw): (String, String) = conn.query_row("SELECT status, doc FROM tasks WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let created: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(status, "queued");
        assert_eq!(created["instruction"], "do the thing");
        assert_eq!(created["agentId"], "claude-code");
        assert_eq!(created["state"]["status"], "queued");
        let (ckind, cevent): (String, String) = conn.query_row("SELECT type, event FROM outbox WHERE type = 'task.created'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(ckind, "task.created");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&cevent).unwrap()["taskId"], id);
        assert!(matches!(super::commit_set_model("t1", Some("composer-3")), Ok(true)));
        let stored: serde_json::Value = serde_json::from_str(&conn.query_row::<String, _, _>("SELECT doc FROM tasks WHERE id = 't1'", [], |r| r.get(0)).unwrap()).unwrap();
        assert_eq!(stored["model"], "composer-3");
        assert!(stored["effort"].is_null());
        let renamed: String = conn.query_row("SELECT type FROM outbox WHERE type = 'task.renamed'", [], |r| r.get(0)).unwrap();
        assert_eq!(renamed, "task.renamed");
        assert!(matches!(super::commit_release_workspace("w1"), Ok(true)));
        let released = doc_only(&conn, "w1");
        assert_eq!(released["state"]["status"], "released");
        assert_eq!(released["state"]["branchKept"], false);
        drop(conn);
        *super::DATA_ROOT.lock().unwrap() = prev;
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn doc(conn: &rusqlite::Connection, table: &str, id: &str) -> (String, serde_json::Value) {
        let (status, raw): (String, String) = conn.query_row(&format!("SELECT status, doc FROM {table} WHERE id = ?1"), [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        (status, serde_json::from_str(&raw).unwrap())
    }

    fn doc_only(conn: &rusqlite::Connection, id: &str) -> serde_json::Value {
        let raw: String = conn.query_row("SELECT doc FROM workspaces WHERE id = ?1", [id], |r| r.get(0)).unwrap();
        serde_json::from_str(&raw).unwrap()
    }
}
