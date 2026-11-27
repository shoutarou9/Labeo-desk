//! Named-pipe access control for the Labeo MCP gateway (docs/12 M5: "a second Windows user cannot open the pipe").
//!
//! Node creates the per-run pipe with Windows' default security, which gives Everyone read access. These modes fix
//! and verify that without a C++ addon:
//!  - `pipe-lockdown <name>`: sets the pipe's DACL to "this user and SYSTEM, full control; nothing else", protected
//!    from inheritance. The pipe's security is shared by all its instances, so later instances keep it.
//!  - `pipe-sddl <name>`: prints the pipe's DACL as SDDL (tests).
//!  - `pipe-probe-other <name>`: tries to open the pipe under a restricted copy of this process's token in which the
//!    user's own SID is deny-only, i.e. as a principal that is *not* this user (stands in for a second Windows user,
//!    which can't be created without admin rights). Prints `{"read":…,"write":…}` with `opened` or `denied`.
//! Each opens the pipe once, which the gateway sees as a connection that never presents a token (not counted).
use std::process::ExitCode;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, LocalFree, ERROR_ACCESS_DENIED, ERROR_PIPE_BUSY, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Security::Authorization::{
    ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SetSecurityInfo, SDDL_REVISION_1,
    SE_KERNEL_OBJECT,
};
use windows_sys::Win32::Security::{
    CreateRestrictedToken, DuplicateTokenEx, GetSecurityDescriptorDacl, GetTokenInformation, RevertToSelf, SecurityImpersonation, TokenImpersonation, TokenUser,
    ACL, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, SID_AND_ATTRIBUTES, TOKEN_ALL_ACCESS, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE, TOKEN_IMPERSONATE,
    TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, OPEN_EXISTING, READ_CONTROL, WRITE_DAC};
use windows_sys::Win32::System::Pipes::WaitNamedPipeW;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken, SetThreadToken};

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() }

unsafe fn from_wide(p: *const u16) -> String {
    let mut n = 0;
    while *p.add(n) != 0 { n += 1; }
    String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
}

/// Opens the pipe with the given access, waiting briefly while every instance is busy.
fn open(name: &str, access: u32) -> Result<HANDLE, u32> {
    let w = wide(name);
    for _ in 0..50 {
        let h = unsafe { CreateFileW(w.as_ptr(), access, 0, null(), OPEN_EXISTING, 0, null_mut()) };
        if h != INVALID_HANDLE_VALUE { return Ok(h); }
        let e = unsafe { GetLastError() };
        if e != ERROR_PIPE_BUSY { return Err(e); }
        unsafe { WaitNamedPipeW(w.as_ptr(), 200) };
    }
    Err(ERROR_PIPE_BUSY)
}

/// The current user's SID as an SDDL string (`S-1-5-21-…`), and the token it came from.
unsafe fn current_user() -> Option<(String, Vec<u8>, HANDLE)> {
    let mut tok: HANDLE = null_mut();
    if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY | TOKEN_IMPERSONATE, &mut tok) == 0 { return None; }
    let mut need = 0u32;
    GetTokenInformation(tok, TokenUser, null_mut(), 0, &mut need);
    let mut buf = vec![0u8; need as usize];
    if GetTokenInformation(tok, TokenUser, buf.as_mut_ptr().cast(), need, &mut need) == 0 { CloseHandle(tok); return None; }
    let user = &*(buf.as_ptr() as *const TOKEN_USER);
    let mut s: *mut u16 = null_mut();
    if ConvertSidToStringSidW(user.User.Sid, &mut s) == 0 { CloseHandle(tok); return None; }
    let sid = from_wide(s);
    LocalFree(s.cast());
    Some((sid, buf, tok))
}

fn lockdown(name: &str) -> ExitCode {
    unsafe {
        let Some((sid, _buf, tok)) = current_user() else { eprintln!("pipe-lockdown: no user token"); return ExitCode::from(70) };
        CloseHandle(tok);
        let sddl = wide(&format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)"));
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, null_mut()) == 0 { return ExitCode::from(70); }
        let (mut present, mut defaulted) = (0i32, 0i32);
        let mut dacl: *mut ACL = null_mut();
        GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted);
        let h = match open(name, WRITE_DAC | READ_CONTROL) { Ok(h) => h, Err(e) => { eprintln!("pipe-lockdown: cannot open the pipe (error {e})"); LocalFree(sd); return ExitCode::from(69); } };
        let r = SetSecurityInfo(h, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, null_mut(), null_mut(), dacl, null());
        CloseHandle(h);
        LocalFree(sd);
        if r != 0 { eprintln!("pipe-lockdown: SetSecurityInfo failed (error {r})"); return ExitCode::from(70); }
        println!("locked");
        ExitCode::SUCCESS
    }
}

fn print_sddl(name: &str) -> ExitCode {
    unsafe {
        let h = match open(name, READ_CONTROL) { Ok(h) => h, Err(e) => { eprintln!("pipe-sddl: cannot open the pipe (error {e})"); return ExitCode::from(69); } };
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        let r = GetSecurityInfo(h, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), null_mut(), null_mut(), &mut sd);
        CloseHandle(h);
        if r != 0 { return ExitCode::from(70); }
        let mut out: *mut u16 = null_mut();
        let ok = ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, SDDL_REVISION_1, DACL_SECURITY_INFORMATION, &mut out, null_mut());
        LocalFree(sd);
        if ok == 0 { return ExitCode::from(70); }
        println!("{}", from_wide(out));
        LocalFree(out.cast());
        ExitCode::SUCCESS
    }
}

fn probe_other(name: &str) -> ExitCode {
    unsafe {
        let Some((_sid, buf, tok)) = current_user() else { return ExitCode::from(70) };
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        // The user's own SID becomes deny-only: allow ACEs for this user no longer apply. Everyone etc. stay.
        let disable = [SID_AND_ATTRIBUTES { Sid: user.User.Sid, Attributes: 0 }];
        let mut restricted: HANDLE = null_mut();
        if CreateRestrictedToken(tok, 0, 1, disable.as_ptr(), 0, null(), 0, null(), &mut restricted) == 0 { CloseHandle(tok); return ExitCode::from(70); }
        let mut imp: HANDLE = null_mut();
        if DuplicateTokenEx(restricted, TOKEN_ALL_ACCESS, null(), SecurityImpersonation, TokenImpersonation, &mut imp) == 0 { return ExitCode::from(70); }
        if SetThreadToken(null(), imp) == 0 { return ExitCode::from(70); }
        let attempt = |access: u32| match open(name, access) {
            Ok(h) => { CloseHandle(h); "opened".to_string() }
            Err(ERROR_ACCESS_DENIED) => "denied".to_string(),
            Err(e) => format!("error-{e}"),
        };
        let read = attempt(GENERIC_READ);
        let write = attempt(GENERIC_READ | GENERIC_WRITE);
        RevertToSelf();
        CloseHandle(imp);
        CloseHandle(restricted);
        CloseHandle(tok);
        println!("{{\"read\":\"{read}\",\"write\":\"{write}\"}}");
        ExitCode::SUCCESS
    }
}

pub fn run(mode: &str, name: Option<&str>) -> ExitCode {
    let Some(name) = name.filter(|n| n.starts_with(r"\\.\pipe\")) else { eprintln!("usage: labeo-supervisor {mode} \\\\.\\pipe\\<name>"); return ExitCode::from(64) };
    match mode {
        "pipe-lockdown" => lockdown(name),
        "pipe-sddl" => print_sddl(name),
        _ => probe_other(name),
    }
}
