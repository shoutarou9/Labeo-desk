#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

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
    Dialog { id: u64, kind: String, extensions: Vec<String>, root: String },
    Unknown,
}

fn parse_line(line: &str) -> Line {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return Line::Unknown };
    if let Some(id) = v.get("id").and_then(|x| x.as_u64()) {
        if let Some(reply) = v.get("reply") {
            return Line::Reply { id, reply: reply.clone() };
        }
        if let Some(kind) = v.get("dialog").and_then(|x| x.as_str()) {
            if matches!(kind, "pick-folder" | "pick-create-parent" | "pick-files" | "pick-project-files") {
                let extensions = v.get("extensions").and_then(|x| x.as_array()).map(|a| {
                    a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect()
                }).unwrap_or_default();
                let root = v.get("root").and_then(|x| x.as_str()).unwrap_or("").to_string();
                return Line::Dialog { id, kind: kind.to_string(), extensions, root };
            }
        }
    }
    if let Some(channel) = v.get("channel").and_then(|x| x.as_str()) {
        if matches!(channel, "labeo:events" | "labeo:activity" | "labeo:sign-in" | "labeo:notifications") {
            return Line::Event { channel: channel.to_string(), payload: v.get("payload").cloned().unwrap_or(Value::Null) };
        }
    }
    Line::Unknown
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

fn open_dialog(parent: Option<&tauri::WebviewWindow>, kind: &str, extensions: &[String], root: &str) -> Vec<String> {
    let mut dlg = rfd::FileDialog::new();
    if let Some(w) = parent { dlg = dlg.set_parent(w); }
    let paths: Vec<std::path::PathBuf> = match kind {
        "pick-folder" | "pick-create-parent" => dlg.pick_folder().into_iter().collect(),
        "pick-project-files" => dlg.set_directory(root).pick_folder().into_iter().collect(),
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
                if let Some(win) = app.get_webview_window("main") { let _ = win.emit(&channel, payload); }
            }
            Line::Dialog { id, kind, extensions, root } => {
                let app = app.clone();
                let sidecar = Arc::clone(&sidecar);
                std::thread::spawn(move || {
                    let parent = app.get_webview_window("main");
                    let paths = open_dialog(parent.as_ref(), &kind, &extensions, &root);
                    let _ = sidecar.write_line(&json!({ "id": id, "paths": paths }));
                });
            }
            Line::Unknown => eprintln!("sidecar: unknown line"),
        }
    }
    sidecar.fail_all();
}

fn spawn_sidecar(app: AppHandle) -> Arc<Sidecar> {
    // Dev shortcut: the repo root is this crate's parent, fixed when the binary is built.
    let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let script = repo.join("out").join("sidecar").join("index.js");
    let spawned = Command::new("node")
        .arg(&script)
        .current_dir(&repo)
        .env("LABEO_VERSION", env!("CARGO_PKG_VERSION"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn();
    let sidecar = Arc::new(Sidecar {
        stdin: Mutex::new(None),
        child: Mutex::new(None),
        waiters: Mutex::new(Waiters { dead: false, next: 0, pending: HashMap::new() }),
    });
    let Ok(mut child) = spawned else {
        eprintln!("sidecar: failed to start");
        sidecar.fail_all();
        return sidecar;
    };
    let stdout = child.stdout.take();
    *sidecar.stdin.lock().expect("stdin") = child.stdin.take();
    *sidecar.child.lock().expect("child") = Some(child);
    if let Some(stdout) = stdout {
        let sidecar = Arc::clone(&sidecar);
        std::thread::spawn(move || read_stdout(stdout, app, sidecar));
    } else {
        sidecar.fail_all();
    }
    sidecar
}

#[tauri::command]
async fn labeo_invoke(app: AppHandle, channel: String, request: Value) -> Result<Value, String> {
    let sidecar = Arc::clone(&*app.state::<Arc<Sidecar>>());
    let Some(rx) = sidecar.begin(&channel, &request) else { return Ok(internal_error()) };
    match tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or_else(|_| internal_error())).await {
        Ok(v) => Ok(v),
        Err(_) => Ok(internal_error()),
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(spawn_sidecar(app.handle().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![labeo_invoke])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(state) = app.try_state::<Arc<Sidecar>>() { state.shutdown(); }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{parse_line, Line};

    #[test]
    fn classifies_sidecar_lines() {
        assert!(matches!(parse_line(r#"{"id":1,"reply":{"ok":true}}"#), Line::Reply { id: 1, .. }));
        assert!(matches!(parse_line(r#"{"channel":"labeo:events","payload":{}}"#), Line::Event { .. }));
        assert!(matches!(parse_line(r#"{"id":2,"dialog":"pick-files","extensions":["txt"]}"#), Line::Dialog { id: 2, .. }));
        assert!(matches!(parse_line(r#"{"id":3,"dialog":"other"}"#), Line::Unknown));
        assert!(matches!(parse_line(r#"{"channel":"labeo:menu-command"}"#), Line::Unknown));
        assert!(matches!(parse_line("not json"), Line::Unknown));
    }
}
