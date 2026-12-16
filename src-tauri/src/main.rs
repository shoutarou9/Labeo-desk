#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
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
    Host { kind: &'static str, script: String },
    Tray { running: u32, status: String, open: String, quit: String },
    Message { id: u64, level: &'static str, title: String, message: String, detail: String, buttons: Vec<String> },
    Unknown,
}

static QUITTING: AtomicBool = AtomicBool::new(false);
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
        if matches!(channel, "labeo:events" | "labeo:activity" | "labeo:sign-in" | "labeo:notifications" | "labeo:menu-command" | "labeo:navigate" | "labeo:update-status") {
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

fn resolve_data_root(explicit: Option<std::ffi::OsString>, local: Option<std::ffi::OsString>) -> Option<std::path::PathBuf> {
    if let Some(root) = explicit.filter(|s| !s.is_empty()) {
        return Some(root.into());
    }
    let local = local.filter(|s| !s.is_empty())?;
    Some(std::path::PathBuf::from(local).join("Labeo-Tauri"))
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
    // Dev shortcut: the repo root is this crate's parent, fixed when the binary is built.
    let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let script = repo.join("out").join("sidecar").join("index.js");
    let mut cmd = Command::new("node");
    cmd.arg(&script)
        .current_dir(&repo)
        .env("LABEO_VERSION", env!("CARGO_PKG_VERSION"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    if let Some(root) = &root {
        cmd.env("LABEO_DATA_ROOT", root);
    }
    if cfg!(debug_assertions) {
        cmd.env("LABEO_DEV_MENU", "1");
    }
    let spawned = cmd.spawn();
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

fn install_tray(app: &AppHandle) {
    let icon_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../build/icon.ico");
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
                if let Some(state) = app.try_state::<Arc<Sidecar>>() { state.shutdown(); }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{backup_if_db, choice_index, file_suffix, parse_line, resolve_data_root, zoom_factor, Line};
    use std::path::PathBuf;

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
        assert!(matches!(parse_line(r#"{"id":4,"dialog":"message","level":"info","message":"Up to date","buttons":["OK"]}"#), Line::Message { id: 4, .. }));
        assert!(matches!(parse_line(r#"{"id":5,"dialog":"message","level":"nope","message":"x","buttons":["OK"]}"#), Line::Unknown));
        assert!(matches!(parse_line("not json"), Line::Unknown));
        assert_eq!(choice_index(&rfd::MessageDialogResult::Ok, &["OK".into()]), 0);
        assert_eq!(choice_index(&rfd::MessageDialogResult::Custom("Update and Restart".into()), &["Update and Restart".into(), "Later".into()]), 0);
        assert_eq!(choice_index(&rfd::MessageDialogResult::Custom("Later".into()), &["Update and Restart".into(), "Later".into()]), 1);
        assert_eq!(choice_index(&rfd::MessageDialogResult::Cancel, &["Update and Restart".into(), "Later".into()]), 1);
        assert!((zoom_factor(0.5) - 1.0954451150103321).abs() < 1e-12);
    }

    #[test]
    fn backs_up_existing_db_and_keeps_five() {
        assert_eq!(resolve_data_root(Some("D:\\x".into()), Some("C:\\Local".into())), Some(PathBuf::from("D:\\x")));
        assert_eq!(resolve_data_root(None, Some("C:\\Local".into())), Some(PathBuf::from("C:\\Local").join("Labeo-Tauri")));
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
}
