use std::ffi::c_void;
use std::process::ExitCode;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_OBJECT_0};
use windows_sys::Win32::System::Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
    QueryInformationJobObject, SetInformationJobObject, TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    CreateProcessW, GetExitCodeProcess, OpenProcess, ResumeThread, WaitForSingleObject, CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT, INFINITE, PROCESS_INFORMATION, PROCESS_SYNCHRONIZE, STARTF_USESTDHANDLES, STARTUPINFOW,
};

use crate::cmdline;

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() }

/// Raw handle that may cross a thread boundary. The job handle lives for the whole process.
#[derive(Clone, Copy)]
struct Shared(usize);
unsafe impl Send for Shared {}

fn accounting(job: HANDLE) -> (u32, u32) {
    let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &mut info as *mut _ as *mut c_void, std::mem::size_of_val(&info) as u32, null_mut())
    };
    if ok == 0 { (0, 0) } else { (info.TotalProcesses, info.ActiveProcesses) }
}

fn write_stats(path: Option<&str>, json: String) {
    if let Some(p) = path { let _ = std::fs::write(p, json); }
}

fn json_str(s: &str) -> String {
    let mut o = String::from("\"");
    for c in s.chars() {
        match c { '"' => o.push_str("\\\""), '\\' => o.push_str("\\\\"), c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)), c => o.push(c) }
    }
    o.push('"');
    o
}

pub fn run(exe: &str, args: &[String], parent: Option<u32>, stats: Option<&str>) -> ExitCode {
    unsafe {
        // 1. The job: everything the agent starts lands in it; closing the last handle kills all of it.
        let job = CreateJobObjectW(null(), null());
        if job.is_null() { eprintln!("labeo-supervisor: CreateJobObject failed ({})", GetLastError()); return ExitCode::from(70); }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        if SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as *const c_void, std::mem::size_of_val(&limits) as u32) == 0 {
            eprintln!("labeo-supervisor: SetInformationJobObject failed ({})", GetLastError());
            return ExitCode::from(70);
        }

        // 2. Die with Labeo: if the parent process ends, kill the job and exit.
        if let Some(pid) = parent {
            let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if h.is_null() {
                eprintln!("labeo-supervisor: parent {pid} is gone; not starting");
                return ExitCode::from(71);
            }
            let (ph, jh) = (Shared(h as usize), Shared(job as usize));
            std::thread::spawn(move || {
                let (ph, jh) = (ph, jh);
                if WaitForSingleObject(ph.0 as HANDLE, INFINITE) == WAIT_OBJECT_0 {
                    TerminateJobObject(jh.0 as HANDLE, 1);
                    std::process::exit(72);
                }
            });
        }

        // 3. Start the agent suspended, with our stdio, no shell; assign it to the job before it runs any code.
        for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            let h = GetStdHandle(which);
            if !h.is_null() && h as isize != -1 { SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT); }
        }
        let mut si: STARTUPINFOW = std::mem::zeroed();
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
        si.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
        si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
        let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
        let app = wide(exe);
        let mut line = wide(&cmdline::build(exe, args));
        let lower = exe.to_ascii_lowercase();
        if lower.ends_with(".cmd") || lower.ends_with(".bat") {
            // These need cmd.exe, i.e. a shell. Labeo resolves npm shims to their real entry point instead.
            eprintln!("labeo-supervisor: refusing to run a batch file without a shell: {exe}");
            write_stats(stats, format!("{{\"error\":{}}}", json_str("batch files are not run")));
            return ExitCode::from(126);
        }
        if CreateProcessW(app.as_ptr(), line.as_mut_ptr(), null(), null(), 1, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, null(), null(), &si, &mut pi) == 0 {
            let e = GetLastError();
            eprintln!("labeo-supervisor: could not start {exe} (error {e})");
            write_stats(stats, format!("{{\"error\":{},\"win32\":{e}}}", json_str("spawn failed")));
            return ExitCode::from(127);
        }
        if AssignProcessToJobObject(job, pi.hProcess) == 0 {
            let e = GetLastError();
            eprintln!("labeo-supervisor: AssignProcessToJobObject failed ({e})");
            TerminateJobObject(job, 1);
            windows_sys::Win32::System::Threading::TerminateProcess(pi.hProcess, 1);
            return ExitCode::from(70);
        }
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);

        // 4. Wait for the agent, then kill whatever it left running (background tasks die with the run).
        WaitForSingleObject(pi.hProcess, INFINITE);
        let mut code: u32 = 1;
        GetExitCodeProcess(pi.hProcess, &mut code);
        CloseHandle(pi.hProcess);
        let (total, active) = accounting(job);
        TerminateJobObject(job, 1);
        write_stats(stats, format!("{{\"childPid\":{},\"exitCode\":{},\"totalProcesses\":{},\"activeAtChildExit\":{}}}", pi.dwProcessId, code, total, active));
        CloseHandle(job);
        // Full 32-bit exit code (ExitCode only carries 8 bits): NTSTATUS crash codes such as 0xC0000005 survive.
        std::process::exit(code as i32)
    }
}
