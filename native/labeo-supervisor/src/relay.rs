//! stdio ↔ per-run named pipe relay for the Labeo MCP server. The token is read from the environment and sent as
//! the first line on the pipe; Labeo's pipe server drops the connection if it doesn't match.
//!
//! The pipe is opened for overlapped I/O. A pipe handle opened for synchronous I/O serializes every operation on its
//! file object, so a read blocked waiting for the server would also block every write from the agent (M3 finding:
//! only the first MCP request got through). Each direction runs on its own thread and waits for its own operation.
use std::io::{Read, Write};
use std::process::ExitCode;
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_IO_PENDING, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, OPEN_EXISTING, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
};
use windows_sys::Win32::System::Threading::CreateEventW;
use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};

/// The pipe handle, shared by the two relay threads (overlapped handles allow concurrent read and write).
#[derive(Clone, Copy)]
struct Pipe(HANDLE);
unsafe impl Send for Pipe {}
unsafe impl Sync for Pipe {}

impl Pipe {
    fn open(name: &str) -> Option<Pipe> {
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        // SQOS identification: the pipe server (Labeo) can identify this client but never impersonate it.
        let h = unsafe {
            CreateFileW(wide.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, null_mut())
        };
        if h == INVALID_HANDLE_VALUE { None } else { Some(Pipe(h)) }
    }

    /// One overlapped read or write, waited for on this thread. None = the pipe is closed or broken.
    fn io(self, buf: *mut u8, len: usize, write: bool) -> Option<usize> {
        unsafe {
            let event = CreateEventW(null(), 1, 0, null());
            if event.is_null() { return None; }
            let mut ov: OVERLAPPED = std::mem::zeroed();
            ov.hEvent = event;
            let len = len.min(u32::MAX as usize) as u32;
            let ok = if write { WriteFile(self.0, buf, len, null_mut(), &mut ov) } else { ReadFile(self.0, buf, len, null_mut(), &mut ov) };
            if ok == 0 && GetLastError() != ERROR_IO_PENDING { CloseHandle(event); return None; }
            let mut n: u32 = 0;
            let done = GetOverlappedResult(self.0, &ov, &mut n, 1);
            CloseHandle(event);
            if done == 0 { None } else { Some(n as usize) }
        }
    }

    fn read(self, buf: &mut [u8]) -> Option<usize> { self.io(buf.as_mut_ptr(), buf.len(), false) }

    fn write_all(self, mut data: &[u8]) -> bool {
        while !data.is_empty() {
            match self.io(data.as_ptr() as *mut u8, data.len(), true) {
                Some(0) | None => return false,
                Some(n) => data = &data[n..],
            }
        }
        true
    }
}

pub fn run() -> ExitCode {
    let (pipe_name, token) = match (std::env::var("LABEO_MCP_PIPE"), std::env::var("LABEO_MCP_TOKEN")) {
        (Ok(p), Ok(t)) if p.starts_with(r"\\.\pipe\") && !t.is_empty() => (p, t),
        _ => { eprintln!("labeo-supervisor mcp-relay: LABEO_MCP_PIPE / LABEO_MCP_TOKEN missing"); return ExitCode::from(64); }
    };
    // The server may be busy accepting another instance; retry briefly.
    let start = Instant::now();
    let pipe = loop {
        match Pipe::open(&pipe_name) {
            Some(p) => break p,
            None if start.elapsed() < Duration::from_secs(5) => std::thread::sleep(Duration::from_millis(50)),
            None => { eprintln!("labeo-supervisor mcp-relay: cannot open pipe (error {})", unsafe { GetLastError() }); return ExitCode::from(69); }
        }
    };
    let handshake = format!("{{\"labeoRelay\":1,\"token\":\"{token}\"}}\n");
    drop(token);
    if !pipe.write_all(handshake.as_bytes()) { return ExitCode::from(69); }
    drop(handshake);

    // pipe → stdout on a thread; stdin → pipe here. Either side closing ends the relay.
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 16 * 1024];
        let mut out = std::io::stdout().lock();
        loop {
            match pipe.read(&mut buf) {
                Some(0) | None => std::process::exit(0),
                Some(n) => { if out.write_all(&buf[..n]).and_then(|_| out.flush()).is_err() { std::process::exit(0); } }
            }
        }
    });
    let mut buf = vec![0u8; 16 * 1024];
    let mut input = std::io::stdin().lock();
    loop {
        match input.read(&mut buf) {
            Ok(0) | Err(_) => return ExitCode::SUCCESS,
            Ok(n) => { if !pipe.write_all(&buf[..n]) { return ExitCode::SUCCESS; } }
        }
    }
}
