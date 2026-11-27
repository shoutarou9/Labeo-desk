// Throwaway stand-in for labeo-supervisor.exe (Phase 0 spike only).
// Usage: jobrun.exe <exe> [args...]
// Starts the child suspended, puts it in a Job Object with KILL_ON_JOB_CLOSE, resumes it, relays stdio by
// handle inheritance, and when the child exits reports how many processes are still alive in the job
// (grandchildren) on stderr before closing the job (which kills them).
using System;
using System.Runtime.InteropServices;

static class JobRun {
  [StructLayout(LayoutKind.Sequential)] struct STARTUPINFO {
    public int cb; public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential)] struct BASIC_LIMIT {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public int LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public int ActiveProcessLimit;
    public UIntPtr Affinity; public int PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct EXT_LIMIT {
    public BASIC_LIMIT Basic; public IO_COUNTERS Io;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  [StructLayout(LayoutKind.Sequential)] struct BASIC_ACCOUNTING {
    public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
    public int TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
  }
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string app, System.Text.StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit,
    int flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr a, string n);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int c, ref EXT_LIMIT i, int l);
  [DllImport("kernel32", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr j, int c, out BASIC_ACCOUNTING i, int l, IntPtr r);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32")] static extern int ResumeThread(IntPtr t);
  [DllImport("kernel32")] static extern int WaitForSingleObject(IntPtr h, int ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out int code);
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);

  static int Main() {
    // Everything after our own argv[0], verbatim, so the caller's quoting is preserved.
    string raw = Environment.CommandLine;
    int i = 0;
    if (raw.StartsWith("\"")) { i = raw.IndexOf('"', 1) + 1; } else { while (i < raw.Length && raw[i] != ' ') i++; }
    string rest = raw.Substring(i).TrimStart();
    if (rest.Length == 0) { Console.Error.WriteLine("jobrun: no command"); return 2; }

    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    var ext = new EXT_LIMIT(); ext.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (!SetInformationJobObject(job, 9, ref ext, Marshal.SizeOf(typeof(EXT_LIMIT)))) { Console.Error.WriteLine("jobrun: SetInformationJobObject " + Marshal.GetLastWin32Error()); return 3; }

    var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    si.dwFlags = 0x100; // STARTF_USESTDHANDLES
    si.hStdInput = GetStdHandle(-10); si.hStdOutput = GetStdHandle(-11); si.hStdError = GetStdHandle(-12);
    PROCESS_INFORMATION pi;
    const int CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400;
    if (!CreateProcessW(null, new System.Text.StringBuilder(rest), IntPtr.Zero, IntPtr.Zero, true,
        CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, null, ref si, out pi)) {
      Console.Error.WriteLine("jobrun: CreateProcess " + Marshal.GetLastWin32Error()); return 4;
    }
    if (!AssignProcessToJobObject(job, pi.hProcess)) { Console.Error.WriteLine("jobrun: Assign " + Marshal.GetLastWin32Error()); return 5; }
    ResumeThread(pi.hThread);
    Console.Error.WriteLine("jobrun: child pid " + pi.dwProcessId + " in job");
    WaitForSingleObject(pi.hProcess, -1);
    int code; GetExitCodeProcess(pi.hProcess, out code);
    BASIC_ACCOUNTING acc;
    QueryInformationJobObject(job, 1, out acc, Marshal.SizeOf(typeof(BASIC_ACCOUNTING)), IntPtr.Zero);
    Console.Error.WriteLine("jobrun: child exited " + code + "; job total=" + acc.TotalProcesses + " stillActive=" + acc.ActiveProcesses + "; closing job");
    CloseHandle(job); // KILL_ON_JOB_CLOSE terminates the survivors
    return code;
  }
}
