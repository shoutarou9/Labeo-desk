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
    Secret(SecretCall),
    Unknown,
}

enum SecretCall {
    Put { id: u64, secret_ref: String, label: String, value: String, created: String },
    Reveal { id: u64, secret_ref: String },
    Remove { id: u64, secret_ref: String },
    Bad { id: u64 },
}

static QUITTING: AtomicBool = AtomicBool::new(false);
static DATA_ROOT: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);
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
    if let Some(id) = v.get("id").and_then(|x| x.as_u64()) {
        if v.get("secret").is_some() {
            if let Some(line) = parse_secret(id, &v) { return line; }
        }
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
            Line::Secret(call) => {
                let sidecar = Arc::clone(&sidecar);
                std::thread::spawn(move || {
                    let _ = sidecar.write_line(&secret_reply(&call));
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
    let entry = keyring::Entry::new("Labeo-Tauri", "data-key").ok()?;
    // Missing or the wrong length stays as it is: never create or replace the key.
    decode_data_key(&entry.get_password().ok()?)
}

fn open_secret_db(root: &std::path::Path, read_only: bool) -> Result<rusqlite::Connection, ()> {
    let flags = if read_only { rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY } else { rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE };
    let conn = rusqlite::Connection::open_with_flags(root.join("data").join("labeo.db"), flags).map_err(|_| ())?;
    conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(|_| ())?;
    Ok(conn)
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

fn normalize_project(mut doc: Value) -> Result<Value, ()> {
    let obj = doc.as_object_mut().ok_or(())?;
    if !obj.get("hasGit").is_some_and(|v| v.is_boolean()) {
        obj.insert("hasGit".to_string(), json!(true));
    }
    Ok(doc)
}

fn rule_summary(doc: &Value) -> Result<Value, ()> {
    let obj = doc.as_object().ok_or(())?;
    let mut out = serde_json::Map::new();
    for key in ["id", "name", "scope"] {
        if let Some(v) = obj.get(key) { out.insert(key.to_string(), v.clone()); }
    }
    Ok(Value::Object(out))
}

fn rows_of(conn: &rusqlite::Connection, sql: &str) -> Result<Vec<Value>, ()> {
    let mut stmt = conn.prepare(sql).map_err(|_| ())?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|_| ())?;
    rows.map(|row| serde_json::from_str(&row.map_err(|_| ())?).map_err(|_| ())).collect()
}

fn read_channel(channel: &str) -> Result<Value, ()> {
    let root = DATA_ROOT.lock().ok().and_then(|g| g.clone()).ok_or(())?;
    let conn = open_secret_db(&root, true)?;
    let docs = match channel {
        "projects:list" => rows_of(&conn, "SELECT doc FROM projects ORDER BY json_extract(doc, '$.createdAt'), id")?,
        "rules:list" => rows_of(&conn, "SELECT doc FROM rule_sets")?,
        _ => return Err(()),
    };
    drop(conn);
    let rows = match channel {
        "projects:list" => docs.into_iter().map(normalize_project).collect::<Result<Vec<_>, _>>()?,
        "rules:list" => docs.iter().map(rule_summary).collect::<Result<Vec<_>, _>>()?,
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
    json!({ "theme": "dark", "chatWidth": 380, "chatHidden": false, "lastProjectId": null })
}

fn ui_prefs(conn: &rusqlite::Connection) -> Result<Value, ()> {
    let Some(doc) = setting_doc(conn, "ui-prefs")? else { return Ok(default_prefs()) };
    let stored: Value = serde_json::from_str(&doc).map_err(|_| ())?;
    let stored = stored.as_object().ok_or(())?;
    let mut out = default_prefs();
    let obj = out.as_object_mut().ok_or(())?;
    for key in ["theme", "chatWidth", "chatHidden", "lastProjectId", "lastModelByAgent", "lastEffortByAgent", "implementationAgent", "openFoldersByProject", "openProjectIds"] {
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
    let allowed = ["theme", "chatWidth", "chatHidden", "lastProjectId", "lastModelByAgent", "lastEffortByAgent", "implementationAgent", "openFoldersByProject", "openProjectIds"];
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

fn read_forward(channel: &str, value: Result<Value, ()>) -> Option<Value> {
    match value {
        Ok(v) => Some(ok_value(v)),
        Err(()) => { eprintln!("{channel}: Node に回した"); None }
    }
}

fn write_result(value: Result<Value, ()>) -> Option<Value> {
    Some(match value {
        Ok(v) => ok_value(v),
        Err(()) => internal_error(),
    })
}

fn try_rust_read(channel: &str, request: &Value) -> Option<Value> {
    if std::env::var_os("LABEO_RUST_READS").is_some_and(|v| v == "0") { return None; }
    match channel {
        "projects:list" | "rules:list" if empty_obj(request) => read_forward(channel, read_channel(channel)),
        "ui:prefs" if empty_obj(request) => read_forward(channel, with_settings(false, ui_prefs)),
        "recent:list" if empty_obj(request) => read_forward(channel, with_settings(false, recent_list)),
        "recent:clear" if empty_obj(request) => write_result(with_settings(true, clear_recent).map(|()| json!(true))),
        "ui:set-prefs" => {
            let Some(prefs) = validate_prefs(request) else { return None };
            write_result(with_settings(true, |conn| save_prefs(conn, prefs)).map(|()| json!(true)))
        }
        "recent:record" => {
            let obj = request.as_object()?;
            if obj.len() != 1 { return None; }
            let path = obj.get("path").and_then(|p| p.as_str()).filter(|p| is_win_path(p))?;
            let path = path.to_string();
            write_result(with_settings(true, |conn| record_recent(conn, &path)).map(|()| json!(true)))
        }
        "labeo:menu-invoke" if request.get("id").and_then(|v| v.as_str()) == Some("file.clear-recent") => {
            write_result(with_settings(true, clear_recent).map(|()| json!(true)))
        }
        _ => None,
    }
}

#[tauri::command]
async fn labeo_invoke(app: AppHandle, channel: String, request: Value) -> Result<Value, String> {
    if let Some(reply) = try_rust_read(&channel, &request) { return Ok(reply); }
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
        assert!(matches!(parse_line(r#"{"id":9,"secret":"reveal","ref":"ss:x"}"#), Line::Secret(_)));
        assert!(matches!(parse_line(r#"{"id":9,"secret":"nope"}"#), Line::Unknown));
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
        conn.execute_batch("CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, repo_root_key TEXT NOT NULL, doc TEXT NOT NULL); CREATE TABLE rule_sets (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, doc TEXT NOT NULL);").unwrap();
        for (id, doc) in [
            ("b", r#"{"id":"b","createdAt":"2020-01-01T00:00:00.000Z","name":"b"}"#),
            ("c", r#"{"id":"c","createdAt":"2021-01-01T00:00:00.000Z","hasGit":false}"#),
            ("a", r#"{"id":"a","createdAt":"2020-01-01T00:00:00.000Z","hasGit":true}"#),
        ] {
            conn.execute("INSERT INTO projects (id, revision, repo_root_key, doc) VALUES (?1, 1, ?1, ?2)", (id, doc)).unwrap();
        }
        conn.execute("INSERT INTO rule_sets (id, revision, doc) VALUES ('r', 1, ?1)", [r#"{"id":"r","name":"Mine","scope":{"kind":"global"},"rules":[]}"#]).unwrap();
        let prev = super::DATA_ROOT.lock().unwrap().clone();
        *super::DATA_ROOT.lock().unwrap() = Some(dir.clone());
        let projects = super::read_channel("projects:list").unwrap();
        let rules = super::read_channel("rules:list").unwrap();
        *super::DATA_ROOT.lock().unwrap() = prev;
        assert_eq!(projects, serde_json::json!([
            {"id":"a","createdAt":"2020-01-01T00:00:00.000Z","hasGit":true},
            {"id":"b","createdAt":"2020-01-01T00:00:00.000Z","name":"b","hasGit":true},
            {"id":"c","createdAt":"2021-01-01T00:00:00.000Z","hasGit":false}
        ]));
        assert_eq!(rules, serde_json::json!([{"id":"r","name":"Mine","scope":{"kind":"global"}}]));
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
        assert_eq!(defaults["value"], serde_json::json!({"theme":"dark","chatWidth":380,"chatHidden":false,"lastProjectId":null}));
        conn.execute("INSERT INTO settings (key, doc) VALUES ('ui-prefs', ?1)", [r#"{"theme":"light","old":1,"lastModelByAgent":{"a":null}}"#]).unwrap();
        let overlaid = super::try_rust_read("ui:prefs", &serde_json::json!({})).unwrap();
        assert_eq!(overlaid["value"]["theme"], "light");
        assert_eq!(overlaid["value"]["chatWidth"], 380);
        assert_eq!(overlaid["value"]["lastModelByAgent"], serde_json::json!({"a":null}));
        assert!(overlaid["value"].get("old").is_none());
        let bad = serde_json::json!({"theme":"blue","chatWidth":380,"chatHidden":false,"lastProjectId":null});
        assert!(super::try_rust_read("ui:set-prefs", &bad).is_none());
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
        assert!(super::try_rust_read("recent:record", &serde_json::json!({"path": two})).is_none());
        assert!(super::try_rust_read("recent:record", &serde_json::json!({"path": "ab"})).is_none());
        assert!(super::try_rust_read("recent:record", &serde_json::json!({"path": "abc", "x": 1})).is_none());
        assert!(super::is_win_path("\u{1F600}ab"));
        let mut prefs = serde_json::json!({"theme":"dark","chatWidth":320.5,"chatHidden":false,"lastProjectId":null});
        assert!(super::try_rust_read("ui:set-prefs", &prefs).is_none());
        prefs["chatWidth"] = serde_json::json!(319);
        assert!(super::try_rust_read("ui:set-prefs", &prefs).is_none());
        prefs["chatWidth"] = serde_json::json!(4001);
        assert!(super::try_rust_read("ui:set-prefs", &prefs).is_none());
        prefs["chatWidth"] = serde_json::json!(320);
        prefs["lastProjectId"] = serde_json::json!("a\0b");
        assert!(super::try_rust_read("ui:set-prefs", &prefs).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
