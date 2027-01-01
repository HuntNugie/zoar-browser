# Standalone native Windows MCP security & sidecar validation harness.
# Can be run independently via the lightweight `m6-02-ci-windows-mcp` workflow
# (~45s, no Gecko build) or invoked from `scripts/ci-windows.ps1` with -Launcher
# and -PipeHelper for full packaged G5 browser validation.
param(
    [string]$PipeHelper = "",
    [string]$Launcher = "",
    [string]$LogsDir = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Set-StrictMode -Version Latest

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (!$LogsDir) {
    $LogsDir = Join-Path $env:TEMP 'zoar-windows-mcp-logs'
}
New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

$goExe = if ($env:ZOAR_GO) { $env:ZOAR_GO } else { (Get-Command go.exe).Source }
$pyExe = (Get-Command python.exe).Source
$nodeExe = (Get-Command node.exe).Source

if (-not ("ZoarMcpWinHarness" -as [type])) {
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

public static class ZoarMcpWinHarness {
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr tokenHandle, uint tokenInfoClass, out uint info, uint len, out uint retLen);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr tokenHandle, uint tokenInfoClass, IntPtr info, uint len, out uint retLen);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool ConvertSidToStringSidW(IntPtr sid, out IntPtr stringSid);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string sddl, uint revision, out IntPtr sd, out uint sdSize);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetSecurityDescriptorDacl(IntPtr sd, out bool daclPresent, out IntPtr dacl, out bool daclDefaulted);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr GetThreadDesktop(uint dwThreadId);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern uint SetSecurityInfo(IntPtr handle, uint objectType, uint securityInfo, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CreateRestrictedToken(IntPtr existingToken, uint flags, uint disableSidCount, IntPtr sidsToDisable, uint deletePrivCount, IntPtr privsToDelete, uint restrictSidCount, IntPtr sidsToRestrict, out IntPtr newToken);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool ConvertStringSidToSidW(string stringSid, out IntPtr sid);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(IntPtr tokenHandle, uint tokenInfoClass, IntPtr tokenInfo, uint tokenInfoLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr handle, out uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateFileW(string fileName, uint access, uint share, ref SECURITY_ATTRIBUTES sa, uint disp, uint flags, IntPtr template);

    [StructLayout(LayoutKind.Sequential)]
    private struct SID_AND_ATTRIBUTES {
        public IntPtr Sid;
        public uint Attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct TOKEN_MANDATORY_LABEL {
        public SID_AND_ATTRIBUTES Label;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_ATTRIBUTES {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public bool bInheritHandle;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUserW(
        IntPtr hToken, string lpApplicationName, string lpCommandLine,
        IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles,
        uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool LogonUserW(
        string lpszUsername, string lpszDomain, string lpszPassword,
        uint dwLogonType, uint dwLogonProvider, out IntPtr phToken);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool ImpersonateLoggedOnUser(IntPtr hToken);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool RevertToSelf();

    public static string DescribeCurrentToken() {
        IntPtr tok;
        if (!OpenProcessToken(GetCurrentProcess(), 0x0008 /* TOKEN_QUERY */, out tok)) {
            throw new InvalidOperationException("OpenProcessToken failed: " + Marshal.GetLastWin32Error());
        }
        try {
            uint session = 0, elev = 0, elevType = 0, ret = 0;
            GetTokenInformation(tok, 12 /* TokenSessionId */, out session, 4, out ret);
            GetTokenInformation(tok, 20 /* TokenElevation */, out elev, 4, out ret);
            GetTokenInformation(tok, 18 /* TokenElevationType */, out elevType, 4, out ret);
            return "SessionId=" + session + " TokenElevation=" + elev + " TokenElevationType=" + elevType;
        } finally {
            CloseHandle(tok);
        }
    }

    public static int ProbePipeAsOtherUser(string username, string password, string pipeName) {
        IntPtr userTok = IntPtr.Zero;
        try {
            // LOGON32_LOGON_INTERACTIVE = 2, LOGON32_PROVIDER_DEFAULT = 0
            if (!LogonUserW(username, ".", password, 2, 0, out userTok)) {
                throw new InvalidOperationException("LogonUserW failed: " + Marshal.GetLastWin32Error());
            }
            if (!ImpersonateLoggedOnUser(userTok)) {
                throw new InvalidOperationException("ImpersonateLoggedOnUser failed: " + Marshal.GetLastWin32Error());
            }
            try {
                var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = false };
                // clientAccess = FILE_READ_DATA|FILE_WRITE_DATA|FILE_READ_ATTRIBUTES|SYNCHRONIZE = 0x00100083
                IntPtr h = CreateFileW(pipeName, 0x00100083u, 0, ref sa, 3 /* OPEN_EXISTING */, 0x00120000u /* SQOS|IDENTIFICATION */, IntPtr.Zero);
                if (h != new IntPtr(-1)) {
                    CloseHandle(h);
                    return 0;
                }
                return Marshal.GetLastWin32Error();
            } finally {
                RevertToSelf();
            }
        } finally {
            if (userTok != IntPtr.Zero) CloseHandle(userTok);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TOKEN_DEFAULT_DACL {
        public IntPtr DefaultDacl;
    }

    private static string GetTokenUserSidString(IntPtr tok) {
        uint needed = 0;
        GetTokenInformation(tok, 1 /* TokenUser */, IntPtr.Zero, 0, out needed);
        IntPtr buf = Marshal.AllocHGlobal((int)needed);
        IntPtr strPtr = IntPtr.Zero;
        try {
            if (!GetTokenInformation(tok, 1 /* TokenUser */, buf, needed, out needed)) {
                throw new InvalidOperationException("GetTokenInformation(TokenUser) failed: " + Marshal.GetLastWin32Error());
            }
            IntPtr sidPtr = Marshal.ReadIntPtr(buf);
            if (!ConvertSidToStringSidW(sidPtr, out strPtr)) {
                throw new InvalidOperationException("ConvertSidToStringSidW failed: " + Marshal.GetLastWin32Error());
            }
            return Marshal.PtrToStringUni(strPtr);
        } finally {
            if (strPtr != IntPtr.Zero) LocalFree(strPtr);
            Marshal.FreeHGlobal(buf);
        }
    }

    public static int RunUnelevated(string commandLine, string workingDir, string logFilePath) {
        return RunUnelevated(commandLine, workingDir, logFilePath, 600000u);
    }

    public static int RunUnelevated(string commandLine, string workingDir, string logFilePath, uint timeoutMs) {
        IntPtr curTok = IntPtr.Zero, luaTok = IntPtr.Zero, medSid = IntPtr.Zero;
        IntPtr logHandle = IntPtr.Zero, nulHandle = IntPtr.Zero, labelPtr = IntPtr.Zero;
        IntPtr sdPtr = IntPtr.Zero, daclStructPtr = IntPtr.Zero;
        var pi = new PROCESS_INFORMATION();
        try {
            const uint TOKEN_ALL_ACCESS = 0x000F01FF;
            if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, out curTok)) {
                throw new InvalidOperationException("OpenProcessToken failed: " + Marshal.GetLastWin32Error());
            }
            string userSid = GetTokenUserSidString(curTok);
            const uint LUA_TOKEN = 0x4;
            if (!CreateRestrictedToken(curTok, LUA_TOKEN, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out luaTok)) {
                throw new InvalidOperationException("CreateRestrictedToken(LUA_TOKEN) failed: " + Marshal.GetLastWin32Error());
            }
            // Fix TokenDefaultDacl and grant WinSta0\Default access for userSid so Medium-Integrity
            // child processes initialize ntdll/user32 cleanly without Administrators enabled.
            string sddl = "D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;" + userSid + ")";
            uint sdSize = 0;
            if (ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out sdPtr, out sdSize)) {
                bool present = false, def = false;
                IntPtr daclPtr = IntPtr.Zero;
                if (GetSecurityDescriptorDacl(sdPtr, out present, out daclPtr, out def) && present && daclPtr != IntPtr.Zero) {
                    var tdd = new TOKEN_DEFAULT_DACL { DefaultDacl = daclPtr };
                    int dsz = Marshal.SizeOf(typeof(TOKEN_DEFAULT_DACL));
                    daclStructPtr = Marshal.AllocHGlobal(dsz);
                    Marshal.StructureToPtr(tdd, daclStructPtr, false);
                    SetTokenInformation(luaTok, 6 /* TokenDefaultDacl */, daclStructPtr, (uint)dsz);
                    // Grant interactive Window Station & Desktop access to userSid (SE_WINDOW_OBJECT = 7, DACL_SECURITY_INFORMATION = 4).
                    IntPtr hwinsta = GetProcessWindowStation();
                    if (hwinsta != IntPtr.Zero) SetSecurityInfo(hwinsta, 7, 4, IntPtr.Zero, IntPtr.Zero, daclPtr, IntPtr.Zero);
                    IntPtr hdesk = GetThreadDesktop(GetCurrentThreadId());
                    if (hdesk != IntPtr.Zero) SetSecurityInfo(hdesk, 7, 4, IntPtr.Zero, IntPtr.Zero, daclPtr, IntPtr.Zero);
                }
            }
            if (!ConvertStringSidToSidW("S-1-16-8192", out medSid)) {
                throw new InvalidOperationException("ConvertStringSidToSidW(Medium) failed: " + Marshal.GetLastWin32Error());
            }
            var tml = new TOKEN_MANDATORY_LABEL {
                Label = new SID_AND_ATTRIBUTES { Sid = medSid, Attributes = 0x00000020 /* SE_GROUP_INTEGRITY */ }
            };
            int sz = Marshal.SizeOf(typeof(TOKEN_MANDATORY_LABEL));
            labelPtr = Marshal.AllocHGlobal(sz);
            Marshal.StructureToPtr(tml, labelPtr, false);
            if (!SetTokenInformation(luaTok, 25 /* TokenIntegrityLevel */, labelPtr, (uint)sz)) {
                throw new InvalidOperationException("SetTokenInformation(Medium) failed: " + Marshal.GetLastWin32Error());
            }
            uint elev = 99, session = 0, ret = 0;
            GetTokenInformation(luaTok, 20 /* TokenElevation */, out elev, 4, out ret);
            GetTokenInformation(luaTok, 12 /* TokenSessionId */, out session, 4, out ret);
            if (elev != 0 || session == 0) {
                throw new InvalidOperationException("Restricted token is not unelevated interactive: SessionId=" + session + " TokenElevation=" + elev);
            }

            var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = true };
            logHandle = CreateFileW(logFilePath, 0x40000000 /* GENERIC_WRITE */, 3 /* READ|WRITE */, ref sa, 2 /* CREATE_ALWAYS */, 0x80, IntPtr.Zero);
            if (logHandle == new IntPtr(-1)) {
                logHandle = IntPtr.Zero;
                throw new InvalidOperationException("CreateFileW failed for " + logFilePath + ": " + Marshal.GetLastWin32Error());
            }
            nulHandle = CreateFileW("NUL", 0x80000000u /* GENERIC_READ */, 3 /* READ|WRITE */, ref sa, 3 /* OPEN_EXISTING */, 0x80, IntPtr.Zero);
            if (nulHandle == new IntPtr(-1)) {
                nulHandle = IntPtr.Zero;
            }
            var si = new STARTUPINFO {
                cb = Marshal.SizeOf(typeof(STARTUPINFO)),
                lpDesktop = @"winsta0\default",
                dwFlags = 0x00000100 /* STARTF_USESTDHANDLES */,
                hStdInput = nulHandle,
                hStdOutput = logHandle,
                hStdError = logHandle
            };
            if (!CreateProcessAsUserW(luaTok, null, commandLine, IntPtr.Zero, IntPtr.Zero, true, 0x08000000 /* CREATE_NO_WINDOW */, IntPtr.Zero, workingDir, ref si, out pi)) {
                throw new InvalidOperationException("CreateProcessAsUserW failed: " + Marshal.GetLastWin32Error());
            }
            uint waitResult = WaitForSingleObject(pi.hProcess, timeoutMs);
            if (waitResult != 0) {
                return waitResult == 258 ? 124 : 1;
            }
            uint exitCode = 1;
            GetExitCodeProcess(pi.hProcess, out exitCode);
            return (int)exitCode;
        } finally {
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (nulHandle != IntPtr.Zero) CloseHandle(nulHandle);
            if (logHandle != IntPtr.Zero) CloseHandle(logHandle);
            if (daclStructPtr != IntPtr.Zero) Marshal.FreeHGlobal(daclStructPtr);
            if (sdPtr != IntPtr.Zero) LocalFree(sdPtr);
            if (labelPtr != IntPtr.Zero) Marshal.FreeHGlobal(labelPtr);
            if (medSid != IntPtr.Zero) LocalFree(medSid);
            if (luaTok != IntPtr.Zero) CloseHandle(luaTok);
            if (curTok != IntPtr.Zero) CloseHandle(curTok);
        }
    }

    public static Task<int> StartUnelevatedAsync(string commandLine, string workingDir, string logFilePath) {
        return Task.Run(() => RunUnelevated(commandLine, workingDir, logFilePath));
    }
}
"@
}

$tempBuildDir = $null
try {
    $pipeSrcDir = Join-Path $repoRoot 'packaging\windows\mcp-pipe'
    if (!$PipeHelper) {
        $tempBuildDir = Join-Path $env:TEMP ('zoar-mcp-pipe-bin-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Force -Path $tempBuildDir | Out-Null
        $PipeHelper = Join-Path $tempBuildDir 'zoar-mcp-pipe.exe'
        Push-Location $pipeSrcDir
        try {
            & $goExe build -trimpath -buildvcs=false -o $PipeHelper ./cmd/zoar-mcp-pipe
            if ($LASTEXITCODE -ne 0) { throw "Failed to build zoar-mcp-pipe.exe ($LASTEXITCODE)" }
        } finally {
            Pop-Location
        }
    }

    # 1. Runner token inspection & elevated rejection gate
    Write-Output ("CI runner token context: " + [ZoarMcpWinHarness]::DescribeCurrentToken())
    $probeDir = Join-Path $LogsDir 'elev-profile-probe'
    New-Item -ItemType Directory -Force -Path $probeDir | Out-Null
    $elevCheck = & $PipeHelper check-profile --path $probeDir 2>&1
    if ($LASTEXITCODE -eq 0) {
        throw "Elevated CI runner token was unexpectedly accepted by zoar-mcp-pipe.exe: $elevCheck"
    }
    Write-Output "PASS elevated Administrator runner token rejected fail-closed ($elevCheck)"

    # 2. Native Windows named-pipe Go unit/DACL/framing/multiplexing tests under unelevated LUA_TOKEN
    $goLog = Join-Path $LogsDir 'windows-mcp-pipe-go-tests.log'
    $goCode = [ZoarMcpWinHarness]::RunUnelevated("`"$goExe`" test -v ./...", $pipeSrcDir, $goLog)
    Get-Content -LiteralPath $goLog | Write-Output
    if ($goCode -ne 0) { throw "Unelevated Windows MCP named-pipe Go tests failed ($goCode)" }
    Write-Output "PASS unelevated native Windows named-pipe Go security & multiplexing tests"

    # 3. Cross-user & separate-logon-session kernel DACL denial + elevated dialer denial
    $probeUser = 'zoar_ci_peer'
    $probePass = 'ZoarCi!' + [Guid]::NewGuid().ToString('N').Substring(0, 12) + '9a'
    $pipeInfoFile = Join-Path $LogsDir 'cross-user-pipe-info.json'
    $pipeStopFile = Join-Path $LogsDir 'cross-user-pipe-stop.flag'
    $pipeSrvLog = Join-Path $LogsDir 'cross-user-pipe-server.log'
    $pipeSrvPy = Join-Path $LogsDir 'cross_user_pipe_srv.py'
    Remove-Item -LiteralPath $pipeInfoFile, $pipeStopFile, $pipeSrvLog, $pipeSrvPy -ErrorAction SilentlyContinue
    @'
import json, os, struct, subprocess, sys, time
helper, info_path, stop_path = sys.argv[1:4]
proc = subprocess.Popen([helper, "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
try:
    hdr = proc.stdout.read(4)
    assert len(hdr) == 4, "missing ready header"
    length = struct.unpack(">I", hdr)[0]
    ready = json.loads(proc.stdout.read(length).decode("utf-8"))
    with open(info_path, "w", encoding="utf-8") as f:
        json.dump(ready, f)
    deadline = time.time() + 30
    while time.time() < deadline and not os.path.exists(stop_path):
        time.sleep(0.1)
finally:
    try: proc.stdin.close()
    except Exception: pass
    try: proc.wait(5)
    except Exception: proc.kill()
'@ | Set-Content -LiteralPath $pipeSrvPy -Encoding UTF8

    & net.exe user $probeUser $probePass /add /y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Failed to create disposable cross-user test account" }
    $srvTask = $null
    try {
        $srvTask = [ZoarMcpWinHarness]::StartUnelevatedAsync(
            "`"$pyExe`" `"$pipeSrvPy`" `"$PipeHelper`" `"$pipeInfoFile`" `"$pipeStopFile`"",
            $repoRoot,
            $pipeSrvLog
        )
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        while (!(Test-Path -LiteralPath $pipeInfoFile) -and [DateTime]::UtcNow -lt $deadline) {
            Start-Sleep -Milliseconds 100
        }
        if (!(Test-Path -LiteralPath $pipeInfoFile)) {
            $srvOut = if (Test-Path -LiteralPath $pipeSrvLog) { Get-Content -LiteralPath $pipeSrvLog -Raw } else { '' }
            throw "Unelevated cross-user pipe server did not emit ready descriptor: $srvOut"
        }
        $pipeDesc = Get-Content -LiteralPath $pipeInfoFile -Raw | ConvertFrom-Json

        $otherErr = [ZoarMcpWinHarness]::ProbePipeAsOtherUser($probeUser, $probePass, $pipeDesc.pipeName)
        if ($otherErr -ne 5) {
            throw "Expected ERROR_ACCESS_DENIED (5) for cross-user pipe probe, got Win32 error $otherErr"
        }
        Write-Output "PASS cross-user / separate-logon-session pipe probe denied at kernel DACL (Win32 error 5: ERROR_ACCESS_DENIED)"

        & $PipeHelper dial --pipe $pipeDesc.pipeName --pid $pipeDesc.pipePid --created-high $pipeDesc.pipeCreatedHigh --created-low $pipeDesc.pipeCreatedLow 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) {
            throw "Elevated dialer unexpectedly succeeded against live unelevated named pipe"
        }
        Write-Output "PASS elevated Administrator dialer rejected fail-closed against live unelevated pipe"
    } finally {
        Set-Content -LiteralPath $pipeStopFile -Value 'stop'
        if ($srvTask) { $null = $srvTask.Wait(15000) }
        & net.exe user $probeUser /delete | Out-Null
        Remove-Item -LiteralPath $pipeInfoFile, $pipeStopFile, $pipeSrvPy -ErrorAction SilentlyContinue
    }

    # 4. Native Windows MCP sidecar build + unit/integration tests
    $mcpDir = Join-Path $repoRoot 'mcp-server'
    Push-Location $mcpDir
    try {
        npm ci --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
        npm test 2>&1 | Tee-Object -FilePath (Join-Path $LogsDir 'windows-mcp-sidecar-tests.log')
        if ($LASTEXITCODE -ne 0) { throw "Windows MCP sidecar tests failed ($LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
    Write-Output "PASS Windows MCP sidecar unit & integration tests"

    # 5. Live unelevated Node.js IpcZoarGateway <-> zoar-mcp-pipe.exe (dial & serve) E2E test
    #    Validates real Windows named-pipe transport, internal pairing-challenge.json,
    #    repeated zero-restart pairing, and clean teardown without needing Gecko.
    $e2eMjs = Join-Path $LogsDir 'win_pipe_sidecar_e2e.mjs'
    $e2eLog = Join-Path $LogsDir 'windows-mcp-pipe-sidecar-e2e.log'
    @'
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [repoRoot, helperExe] = process.argv.slice(2);
const { IpcZoarGateway } = await import(pathToFileURL(path.join(repoRoot, "mcp-server/dist/src/gateway/ipc-gateway.js")).href);
const { IpcFrameDecoder, encodeIpcFrame, IPC_PROTOCOL_VERSION, MAX_IPC_FRAME_BYTES } = await import(pathToFileURL(path.join(repoRoot, "mcp-server/dist/src/client/framing.js")).href);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zoar-win-e2e-"));
const epDir = path.join(tmpRoot, "zoar-mcp");
fs.mkdirSync(epDir, { recursive: true });
const epFile = path.join(epDir, "endpoint.json");
const chFile = path.join(epDir, "pairing-challenge.json");

const srv = spawn(helperExe, ["serve"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
const dec = new IpcFrameDecoder(MAX_IPC_FRAME_BYTES);
let readyResolve;
const readyPromise = new Promise(r => { readyResolve = r; });

let activeTicket = null;
let pairCount = 0;
let activeAgentId = null;

srv.stdout.on("data", chunk => {
  for (const msg of dec.push(chunk)) {
    if (msg.type === "ready") {
      readyResolve(msg);
    } else if (msg.type === "conn.frame") {
      const req = typeof msg.payload === "string" ? JSON.parse(msg.payload) : msg.payload;
      const reply = payload => srv.stdin.write(encodeIpcFrame({ type: "conn.send", connectionId: msg.connectionId, payload }));
      if (req.op === "pair.request") {
        if (!activeTicket || req.pairingTicket !== activeTicket) {
          reply({ v: IPC_PROTOCOL_VERSION, id: req.id, ok: false, error: { code: "PERMISSION_DENIED", message: "No open pairing window." } });
          continue;
        }
        activeTicket = null;
        fs.rmSync(chFile, { force: true });
        pairCount += 1;
        activeAgentId = `win-agent-${pairCount}`;
        reply({
          v: IPC_PROTOCOL_VERSION,
          id: req.id,
          ok: true,
          result: {
            paired: true,
            metadataGranted: true,
            agentId: activeAgentId,
            claimedLabel: req.clientLabel,
            instanceId: "win-inst-1",
            credential: "cd".repeat(32),
            capabilities: ["connection"],
            issuedAt: Date.now(),
            expiresAt: Date.now() + 60000,
            revocationEpoch: pairCount,
          },
        });
      } else if (req.op === "connection.status") {
        if (!activeAgentId || req.auth?.agentId !== activeAgentId) {
          reply({ v: IPC_PROTOCOL_VERSION, id: req.id, ok: false, error: { code: "PERMISSION_DENIED", message: "Revoked." } });
          continue;
        }
        reply({
          v: IPC_PROTOCOL_VERSION,
          id: req.id,
          ok: true,
          result: {
            ok: true, mode: "ipc", browserConnected: true, authenticated: true,
            realProfileAccessed: false, metadataToolsEnabled: true, accessLevel: "read-only-metadata",
            agentId: activeAgentId, claimedLabel: "Antigravity Windows", instanceId: "win-inst-1",
            capabilities: ["connection"], authorizedCapabilities: ["read:workspaces"],
            supportedCapabilities: ["zoar_status", "workspace_list"],
            metadataGrantExpiresAt: Date.now() + 60000, expiresAt: Date.now() + 60000,
            revocationEpoch: pairCount, notice: "Connected via Windows named pipe.",
          },
        });
      } else if (req.op === "metadata.workspace_list") {
        reply({
          v: IPC_PROTOCOL_VERSION,
          id: req.id,
          ok: true,
          result: { mode: "ipc", browserConnected: true, workspaces: [], total: 0, nextCursor: null },
        });
      }
    }
  }
});

try {
  const ready = await readyPromise;
  fs.writeFileSync(epFile, JSON.stringify({
    protocolVersion: IPC_PROTOCOL_VERSION,
    transport: "win32-named-pipe",
    pipeName: ready.pipeName,
    pipePid: ready.pipePid,
    pipeCreatedHigh: ready.pipeCreatedHigh,
    pipeCreatedLow: ready.pipeCreatedLow,
    instanceId: "win-inst-1",
    profileHash: "winhash1",
    pid: process.pid,
  }));

  const gw = new IpcZoarGateway({
    endpointPath: epFile,
    clientLabel: "Antigravity Windows",
    windowsPipeHelperPath: helperExe,
    autoPairOnce: true,
  });

  const writeChallenge = (id, ticket) => {
    activeTicket = ticket;
    fs.writeFileSync(chFile, JSON.stringify({
      version: 1, challengeId: id, pairingTicket: ticket, instanceId: "win-inst-1", expiresAt: Date.now() + 60000,
    }));
  };

  try {
    // 1. Unpaired with closed window fails closed.
    await assert.rejects(gw.getStatus({ requestId: "w1", signal: new AbortController().signal }));

    // 2. Open pairing window -> direct status succeeds over stdio+win32-pipe.
    writeChallenge("wch-1", "11".repeat(16));
    const st1 = await gw.getStatus({ requestId: "w2", signal: new AbortController().signal });
    assert.equal(st1.transport, "stdio+win32-pipe");
    assert.equal(st1.authenticated, true);
    assert.equal(st1.agentId, "win-agent-1");

    const ws1 = await gw.listWorkspaces({}, { requestId: "w3", signal: new AbortController().signal });
    assert.equal(ws1.mode, "ipc");

    // 3. Revoke agent -> fails closed; open fresh challenge -> SAME gateway re-pairs with zero restart!
    activeAgentId = null;
    await assert.rejects(gw.getStatus({ requestId: "w4", signal: new AbortController().signal }));

    writeChallenge("wch-2", "22".repeat(16));
    const st2 = await gw.getStatus({ requestId: "w5", signal: new AbortController().signal });
    assert.equal(st2.agentId, "win-agent-2");
    assert.equal(pairCount, 2);
    console.log("PASS live unelevated Node sidecar <-> zoar-mcp-pipe.exe (stdio+win32-pipe) + zero-restart re-pairing");
  } finally {
    await gw.close();
  }
} finally {
  try { srv.stdin.end(); } catch {}
  try { srv.kill(); } catch {}
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
'@ | Set-Content -LiteralPath $e2eMjs -Encoding UTF8

    $e2eCode = [ZoarMcpWinHarness]::RunUnelevated("`"$nodeExe`" `"$e2eMjs`" `"$repoRoot`" `"$PipeHelper`"", $repoRoot, $e2eLog)
    Get-Content -LiteralPath $e2eLog | Write-Output
    Remove-Item -LiteralPath $e2eMjs -ErrorAction SilentlyContinue
    if ($e2eCode -ne 0) { throw "Live unelevated Node sidecar <-> Windows named pipe E2E test failed ($e2eCode)" }

    # 6. Full packaged browser G5 suite (only when -Launcher is provided by full Windows QA pipeline)
    if ($Launcher) {
        $g5Script = Join-Path $repoRoot 'tests\mcp_production_windows.py'
        $g5Log = Join-Path $LogsDir 'windows-mcp-g5.log'
        $g5Code = [ZoarMcpWinHarness]::RunUnelevated("`"$pyExe`" `"$g5Script`" `"$Launcher`" `"$LogsDir`" --session-soak", $repoRoot, $g5Log, [uint32]1500000)
        Get-Content -LiteralPath $g5Log | Write-Output
        if ($g5Code -ne 0) { throw "Unelevated packaged Windows MCP G5 validation failed ($g5Code)" }
        Write-Output "PASS packaged Windows G5 browser & external MCP client suite"
    }

    Write-Output "PASS Windows MCP standalone security & transport validation complete"
} finally {
    if ($tempBuildDir -and (Test-Path -LiteralPath $tempBuildDir)) {
        Remove-Item -LiteralPath $tempBuildDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
