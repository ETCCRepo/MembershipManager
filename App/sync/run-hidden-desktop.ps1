# Runs one command on a separate, never-shown Windows desktop, waits for it and exits with its exit code. Windows opened
# by that command (the real Chrome the ClubExpress report needs) cannot take the keyboard or appear over anyone's work.
# The command line is read from the environment variable ETCC_DESKTOP_COMMAND (so no quoting passes through PowerShell).
param([int]$TimeoutSeconds = 600)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class HiddenDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr devmode, int flags, uint access, IntPtr attributes);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, System.Text.StringBuilder command, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  public static int Run(string command, string dir, int timeoutSeconds) {
    IntPtr desktop = CreateDesktopW("etcc-membership-jobs", IntPtr.Zero, IntPtr.Zero, 0, 0x10000000 /* GENERIC_ALL */, IntPtr.Zero);
    if (desktop == IntPtr.Zero) throw new Win32Exception();
    try {
      var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(si); si.lpDesktop = "winsta0\\etcc-membership-jobs";
      PROCESS_INFORMATION pi;
      if (!CreateProcessW(null, new System.Text.StringBuilder(command), IntPtr.Zero, IntPtr.Zero, false, 0x08000000 /* CREATE_NO_WINDOW */, IntPtr.Zero, dir, ref si, out pi)) throw new Win32Exception();
      try {
        if (WaitForSingleObject(pi.hProcess, (uint)timeoutSeconds * 1000) != 0) { TerminateProcess(pi.hProcess, 124); return 124; }
        uint code; GetExitCodeProcess(pi.hProcess, out code); return (int)code;
      } finally { CloseHandle(pi.hThread); CloseHandle(pi.hProcess); }
    } finally { CloseDesktop(desktop); }
  }
}
'@
if (-not $env:ETCC_DESKTOP_COMMAND) { throw 'ETCC_DESKTOP_COMMAND is not set.' }
exit [HiddenDesktop]::Run($env:ETCC_DESKTOP_COMMAND, (Get-Location).Path, $TimeoutSeconds)
