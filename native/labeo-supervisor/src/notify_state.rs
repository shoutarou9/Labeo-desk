//! `labeo-supervisor notify-state` (M7): is Windows asking apps to stay quiet right now? Prints one JSON line:
//! `{"quns":<n>,"focusAssist":<n|null>}`.
//! - `quns`: `SHQueryUserNotificationState` (documented): 1 not present, 2 busy, 3 full-screen Direct3D,
//!   4 presentation mode, 5 accepts notifications, 6 quiet time, 7 a Windows Store app is running full screen.
//! - `focusAssist`: Focus Assist's active profile (0 off, 1 priority only, 2 alarms only), read from the shell's WNF
//!   state `WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED` through `NtQueryWnfStateData`. That API is undocumented, so it
//!   is looked up at run time and any failure gives `null` (Labeo then relies on `quns` and on Windows itself, which
//!   holds back toast banners during Focus Assist anyway).
use std::ffi::c_void;
use std::process::ExitCode;

#[link(name = "shell32")]
extern "system" { fn SHQueryUserNotificationState(p: *mut i32) -> i32; }
#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(name: *const u16) -> *mut c_void;
    fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
}

type NtQueryWnfStateData = unsafe extern "system" fn(*const u64, *const c_void, *const c_void, *mut u32, *mut c_void, *mut u32) -> i32;
const WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED: u64 = 0x0D83_063E_A3BF_1C75;

fn focus_assist() -> Option<u32> {
    unsafe {
        let name: Vec<u16> = "ntdll.dll\0".encode_utf16().collect();
        let ntdll = GetModuleHandleW(name.as_ptr());
        if ntdll.is_null() { return None; }
        let f = GetProcAddress(ntdll, b"NtQueryWnfStateData\0".as_ptr());
        if f.is_null() { return None; }
        let query: NtQueryWnfStateData = std::mem::transmute(f);
        let state = WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED;
        let mut stamp: u32 = 0;
        let mut value: u32 = 0;
        let mut size: u32 = 4;
        let status = query(&state, std::ptr::null(), std::ptr::null(), &mut stamp, &mut value as *mut u32 as *mut c_void, &mut size);
        if status < 0 || size != 4 { return None; }
        Some(value)
    }
}

pub fn run() -> ExitCode {
    let mut quns: i32 = 0;
    let hr = unsafe { SHQueryUserNotificationState(&mut quns) };
    if hr < 0 { quns = 0; }
    let fa = focus_assist().map_or("null".to_string(), |v| v.to_string());
    println!("{{\"quns\":{},\"focusAssist\":{}}}", quns, fa);
    ExitCode::SUCCESS
}
