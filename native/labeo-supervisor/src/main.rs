//! labeo-supervisor.exe (docs/01 "Native helper for Job Objects", docs/12 M2).
//!
//! `labeo-supervisor run [--parent <pid>] [--stats-file <path>] -- <exe> [args...]`
//!   Creates a Job Object with kill-on-close, starts <exe> suspended *without a shell*, assigns it to the job and
//!   resumes it. The child inherits this process's stdio and environment, so Labeo talks to it directly.
//!   - When <exe> exits, everything still in the job (background grandchildren) is killed and this process exits
//!     with the child's exit code.
//!   - When the parent (Labeo) dies, the job is killed: no agent process survives Labeo.
//!   - Killing this process (TerminateProcess) closes the job handle, so the kernel kills the whole tree.
//!
//! `labeo-supervisor mcp-relay`
//!   The stdio MCP server an agent starts for the Labeo MCP server. Connects to the per-run named pipe in
//!   `LABEO_MCP_PIPE`, presents `LABEO_MCP_TOKEN` (both from the environment, never argv), then relays bytes both ways.
//!
//! `labeo-supervisor pipe-lockdown | pipe-sddl | pipe-probe-other <pipe>` (M5): restrict a named pipe to this user,
//!   print its DACL, or try to open it as a principal that is not this user. See pipe_acl.rs.
//!
//! `labeo-supervisor notify-state` (M7): Windows' "stay quiet" state (Focus Assist, presentation, full screen) as JSON.
#![cfg(windows)]

mod cmdline;
mod job;
mod notify_state;
mod pipe_acl;
mod relay;

use std::process::ExitCode;

fn usage() -> ExitCode {
    eprintln!("usage: labeo-supervisor run [--parent <pid>] [--stats-file <path>] -- <exe> [args...]\n       labeo-supervisor mcp-relay\n       labeo-supervisor --version");
    ExitCode::from(64)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("--version") => { println!("labeo-supervisor {}", env!("CARGO_PKG_VERSION")); ExitCode::SUCCESS }
        Some("mcp-relay") => relay::run(),
        Some("notify-state") => notify_state::run(),
        Some(m @ ("pipe-lockdown" | "pipe-sddl" | "pipe-probe-other")) => pipe_acl::run(m, args.get(1).map(String::as_str)),
        Some("run") => {
            let mut parent: Option<u32> = None;
            let mut stats: Option<String> = None;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--parent" => { parent = args.get(i + 1).and_then(|s| s.parse().ok()); i += 2; }
                    "--stats-file" => { stats = args.get(i + 1).cloned(); i += 2; }
                    "--" => { i += 1; break; }
                    _ => return usage(),
                }
            }
            let child = &args[i..];
            if child.is_empty() { return usage(); }
            job::run(&child[0], &child[1..], parent, stats.as_deref())
        }
        _ => usage(),
    }
}
