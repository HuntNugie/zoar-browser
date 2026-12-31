# Runs only on the disposable Windows GitHub-hosted runner.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Set-StrictMode -Version Latest

$env:ZOAR_CI_ROOT = $env:ZOAR_CI_ROOT.Replace('\', '/')
$logs = Join-Path $env:ZOAR_CI_ROOT 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$env:ZOAR_PRODUCT_ROOT = $env:GITHUB_WORKSPACE.Replace('\', '/')
$env:ZOAR_GO = (Get-Command go.exe).Source
$env:ZOAR_WINDRES = (Get-Command windres.exe).Source
$env:ZOAR_MAGICK = (Get-Command magick.exe).Source
$env:ZOAR_ISCC = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
if (!(Test-Path -LiteralPath $env:ZOAR_ISCC -PathType Leaf)) {
    throw "The standard Windows image did not provide Inno Setup"
}

$bootstrap = Join-Path $env:ZOAR_CI_ROOT 'MozillaBuildSetup-4.2.1.exe'
Invoke-WebRequest -Uri 'https://ftp.mozilla.org/pub/mozilla/libraries/win32/MozillaBuildSetup-4.2.1.exe' -OutFile $bootstrap
if ((Get-FileHash -LiteralPath $bootstrap -Algorithm SHA256).Hash.ToLowerInvariant() -ne
    '8ef5b3d2087e4867dc75bf19f5e62f12e917f518239415723cc70896b6f1e3d8') {
    throw "MozillaBuild download checksum mismatch"
}
$setup = Start-Process -FilePath $bootstrap -ArgumentList '/S', '/D=C:\mozilla-build' -Wait -PassThru
if ($setup.ExitCode -ne 0) {
    throw "MozillaBuild installation failed ($($setup.ExitCode))"
}
Remove-Item -LiteralPath $bootstrap
$env:MOZILLABUILD = 'C:\mozilla-build'
& "$env:MOZILLABUILD\start-shell.bat" -no-start -defterm -c 'bash $ZOAR_PRODUCT_ROOT/scripts/ci-build.sh'
if ($LASTEXITCODE -ne 0) {
    throw "Windows build or tests failed ($LASTEXITCODE)"
}

function Invoke-Installer($File, [string[]]$ExtraArgs = @()) {
    $allArgs = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') + $ExtraArgs
    $result = Start-Process -FilePath $File -ArgumentList $allArgs -Wait -PassThru
    if ($result.ExitCode -ne 0) {
        throw "$File returned $($result.ExitCode)"
    }
}

Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public static class ZoarWindowsInspector {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryExW(string path, IntPtr file, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeLibrary(IntPtr module);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr FindResourceW(IntPtr module, IntPtr name, IntPtr type);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LoadResource(IntPtr module, IntPtr resInfo);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LockResource(IntPtr resData);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint SizeofResource(IntPtr module, IntPtr resInfo);

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PROPERTYKEY {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct PROPVARIANT {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr ptrVal;
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink {}

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PROPERTYKEY key);
        [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
        [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
        [PreserveSig] int Commit();
    }

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PROPVARIANT pvar);

    // Unelevated Medium-Integrity token runner for native Windows MCP security tests
    // (preserves exact production TokenElevation == 0 & interactive SessionId != 0 gates).
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr tokenHandle, uint tokenInfoClass, out uint info, uint len, out uint retLen);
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
    [DllImport("kernel32.dll", SetLastError = true)]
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
    private static extern bool CreateProcessWithTokenW(
        IntPtr hToken, uint dwLogonFlags, string lpApplicationName, string lpCommandLine,
        uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    public static string DescribeCurrentToken() {
        IntPtr tok;
        if (!OpenProcessToken(GetCurrentProcess(), 0x0008 /* TOKEN_QUERY */, out tok)) {
            throw new InvalidOperationException("OpenProcessToken failed: " + Marshal.GetLastWin32Error());
        }
        try {
            uint session = 0, elev = 0, ret = 0;
            GetTokenInformation(tok, 12 /* TokenSessionId */, out session, 4, out ret);
            GetTokenInformation(tok, 20 /* TokenElevation */, out elev, 4, out ret);
            return "SessionId=" + session + " TokenElevation=" + elev;
        } finally {
            CloseHandle(tok);
        }
    }

    public static int RunUnelevated(string commandLine, string workingDir, string logFilePath) {
        IntPtr curTok = IntPtr.Zero, luaTok = IntPtr.Zero, medSid = IntPtr.Zero, logHandle = IntPtr.Zero;
        IntPtr labelPtr = IntPtr.Zero;
        var pi = new PROCESS_INFORMATION();
        try {
            const uint TOKEN_ACCESS = 0x0002 | 0x0008 | 0x0001 | 0x0080 | 0x0040; // DUPLICATE|QUERY|ASSIGN_PRIMARY|ADJUST_DEFAULT|ADJUST_GROUPS
            if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ACCESS, out curTok)) {
                throw new InvalidOperationException("OpenProcessToken failed: " + Marshal.GetLastWin32Error());
            }
            const uint LUA_TOKEN = 0x4;
            if (!CreateRestrictedToken(curTok, LUA_TOKEN, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out luaTok)) {
                throw new InvalidOperationException("CreateRestrictedToken(LUA_TOKEN) failed: " + Marshal.GetLastWin32Error());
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

            var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = true };
            logHandle = CreateFileW(logFilePath, 0x40000000 /* GENERIC_WRITE */, 3 /* READ|WRITE */, ref sa, 2 /* CREATE_ALWAYS */, 0x80, IntPtr.Zero);
            if (logHandle == new IntPtr(-1)) {
                logHandle = IntPtr.Zero;
                throw new InvalidOperationException("CreateFileW failed for " + logFilePath + ": " + Marshal.GetLastWin32Error());
            }
            var si = new STARTUPINFO {
                cb = Marshal.SizeOf(typeof(STARTUPINFO)),
                dwFlags = 0x00000100 /* STARTF_USESTDHANDLES */,
                hStdOutput = logHandle,
                hStdError = logHandle
            };
            if (!CreateProcessWithTokenW(luaTok, 0, null, commandLine, 0x08000000 /* CREATE_NO_WINDOW */, IntPtr.Zero, workingDir, ref si, out pi)) {
                throw new InvalidOperationException("CreateProcessWithTokenW failed: " + Marshal.GetLastWin32Error());
            }
            WaitForSingleObject(pi.hProcess, 600000);
            uint exitCode = 1;
            GetExitCodeProcess(pi.hProcess, out exitCode);
            return (int)exitCode;
        } finally {
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (logHandle != IntPtr.Zero) CloseHandle(logHandle);
            if (labelPtr != IntPtr.Zero) Marshal.FreeHGlobal(labelPtr);
            if (medSid != IntPtr.Zero) LocalFree(medSid);
            if (luaTok != IntPtr.Zero) CloseHandle(luaTok);
            if (curTok != IntPtr.Zero) CloseHandle(curTok);
        }
    }

    public static string GetShortcutAppUserModelId(string shortcutPath) {
        var link = new ShellLink();
        try {
            ((System.Runtime.InteropServices.ComTypes.IPersistFile)link).Load(shortcutPath, 0);
            var store = (IPropertyStore)link;
            var key = new PROPERTYKEY {
                fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),
                pid = 5
            };
            PROPVARIANT pv;
            int hr = store.GetValue(ref key, out pv);
            if (hr != 0) {
                throw new InvalidOperationException("IPropertyStore.GetValue failed: 0x" + hr.ToString("X"));
            }
            try {
                if (pv.vt == 31 && pv.ptrVal != IntPtr.Zero) {
                    return Marshal.PtrToStringUni(pv.ptrVal) ?? "";
                }
                if (pv.vt == 8 && pv.ptrVal != IntPtr.Zero) {
                    return Marshal.PtrToStringBSTR(pv.ptrVal) ?? "";
                }
                return pv.vt == 0 ? "" : "<vt=" + pv.vt + ">";
            } finally {
                PropVariantClear(ref pv);
            }
        } finally {
            Marshal.ReleaseComObject(link);
        }
    }

    public static void AssertExeIconsMatchIco(string exePath, string icoPath, int[] groupIds) {
        byte[] ico = File.ReadAllBytes(icoPath);
        int count = BitConverter.ToUInt16(ico, 4);
        byte[][] expectedFrames = new byte[count][];
        for (int i = 0; i < count; i++) {
            int entry = 6 + i * 16;
            int size = BitConverter.ToInt32(ico, entry + 8);
            int offset = BitConverter.ToInt32(ico, entry + 12);
            expectedFrames[i] = new byte[size];
            Buffer.BlockCopy(ico, offset, expectedFrames[i], 0, size);
        }

        IntPtr module = LoadLibraryExW(exePath, IntPtr.Zero, 0x00000022u);
        if (module == IntPtr.Zero) {
            throw new InvalidOperationException("LoadLibraryExW failed for " + exePath);
        }
        try {
            foreach (int groupId in groupIds) {
                byte[] group = ReadResource(module, new IntPtr(14), new IntPtr(groupId));
                int grpCount = BitConverter.ToUInt16(group, 4);
                if (grpCount != count) {
                    throw new InvalidOperationException(exePath + " icon group " + groupId + " has " + grpCount + " frames, expected " + count);
                }
                for (int i = 0; i < grpCount; i++) {
                    int iconId = BitConverter.ToUInt16(group, 6 + i * 14 + 12);
                    byte[] actual = ReadResource(module, new IntPtr(3), new IntPtr(iconId));
                    if (actual.Length != expectedFrames[i].Length) {
                        throw new InvalidOperationException(exePath + " icon frame " + iconId + " size mismatch");
                    }
                    for (int b = 0; b < actual.Length; b++) {
                        if (actual[b] != expectedFrames[i][b]) {
                            throw new InvalidOperationException(exePath + " icon frame " + iconId + " content mismatch at byte " + b);
                        }
                    }
                }
            }
        } finally {
            FreeLibrary(module);
        }
    }

    private static byte[] ReadResource(IntPtr module, IntPtr type, IntPtr name) {
        IntPtr hRes = FindResourceW(module, name, type);
        if (hRes == IntPtr.Zero) {
            throw new InvalidOperationException("Missing PE resource type=" + type + " id=" + name);
        }
        uint size = SizeofResource(module, hRes);
        IntPtr hMem = LoadResource(module, hRes);
        IntPtr ptr = LockResource(hMem);
        byte[] data = new byte[size];
        Marshal.Copy(ptr, data, 0, (int)size);
        return data;
    }
}
"@

function Assert-ZoarShortcut($ShortcutPath, $ExpectedTarget, $ExpectedIcon) {
    if (!(Test-Path -LiteralPath $ShortcutPath -PathType Leaf)) {
        throw "Missing expected shortcut: $ShortcutPath"
    }
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($ShortcutPath)
    if ($link.TargetPath -ne $ExpectedTarget) {
        throw "Shortcut $ShortcutPath target mismatch: $($link.TargetPath) != $ExpectedTarget"
    }
    if ($link.IconLocation -ne "$ExpectedIcon,0") {
        throw "Shortcut $ShortcutPath icon mismatch: $($link.IconLocation) != $ExpectedIcon,0"
    }
    $aumid = [ZoarWindowsInspector]::GetShortcutAppUserModelId($ShortcutPath)
    if ($aumid -ne 'ZoarBrowser.PureFocus') {
        throw "Shortcut $ShortcutPath AUMID mismatch: '$aumid' != 'ZoarBrowser.PureFocus'"
    }
}

function Test-InstalledPackage {
    $out = Join-Path $env:ZOAR_CI_ROOT 'artifacts'
    $manifest = Get-Content (Join-Path $out 'package-manifest.json') -Raw | ConvertFrom-Json
    $artifact = @($manifest.artifacts)[0]
    $installer = Join-Path $out $artifact.file
    if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne $artifact.sha256) {
        throw 'Windows installer checksum mismatch'
    }

    $installDir = Join-Path $env:LOCALAPPDATA 'Programs\Zoar Browser'
    $profile = Join-Path $env:APPDATA 'Zoar Browser\Profiles\default'
    $desktopShortcut = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Zoar Browser.lnk'
    if ((Test-Path -LiteralPath $installDir) -or (Test-Path -LiteralPath $profile)) {
        throw 'The Windows smoke test requires a fresh runner'
    }
    Invoke-Installer $installer @('/TASKS=desktopicon')
    $launcher = Join-Path $installDir 'zoar-browser.exe'
    $iconFile = Join-Path $installDir 'zoar-browser.ico'
    $browser = Join-Path $installDir 'runtime\firefox.exe'
    $pipeHelper = Join-Path $installDir 'runtime\zoar-mcp-pipe.exe'
    $mcpSidecar = Join-Path $installDir 'runtime\zoar-mcp-sidecar\dist\src\index.js'
    $windowIcon = Join-Path $installDir 'runtime\browser\chrome\icons\default\main-window.ico'
    $visualTile = Join-Path $installDir 'runtime\browser\VisualElements\VisualElements_150.png'
    $uninstaller = Join-Path $installDir 'unins000.exe'
    $startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Zoar Browser\Zoar Browser.lnk'
    foreach ($required in $launcher, $iconFile, $browser, $pipeHelper, $mcpSidecar, $windowIcon, $visualTile, $uninstaller, $startMenu, $desktopShortcut) {
        if (!(Test-Path -LiteralPath $required -PathType Leaf)) {
            throw "Installer did not create expected file: $required"
        }
    }

    # Verify executable PE icon resources, shortcuts, AUMID, and TaskBarIDs registry binding.
    [ZoarWindowsInspector]::AssertExeIconsMatchIco($launcher, $iconFile, @(1))
    [ZoarWindowsInspector]::AssertExeIconsMatchIco($browser, $iconFile, @(1, 2, 3, 4, 5, 32512))
    Assert-ZoarShortcut $startMenu $launcher $iconFile
    Assert-ZoarShortcut $desktopShortcut $launcher $iconFile
    $taskbarRegPath = 'HKCU:\Software\Mozilla\Firefox\TaskBarIDs'
    $runtimeDir = Join-Path $installDir 'runtime'
    $regAumid = Get-ItemPropertyValue -Path $taskbarRegPath -Name $runtimeDir -ErrorAction Stop
    if ($regAumid -ne 'ZoarBrowser.PureFocus') {
        throw "TaskBarIDs registry AUMID mismatch: '$regAumid' != 'ZoarBrowser.PureFocus'"
    }
    Write-Output 'PASS executable PE icons, window icons, shortcuts, and TaskBarIDs AUMID verified on fresh install'

    $policy = Get-Content (Join-Path $installDir 'runtime\distribution\policies.json') -Raw | ConvertFrom-Json
    if (!$policy.policies.DisableAppUpdate) {
        throw "The installed QA build lost its update policy"
    }
    foreach ($filename in 'updater.exe', 'maintenanceservice.exe', 'maintenanceservice_installer.exe', 'default-browser-agent.exe') {
        if (Test-Path -LiteralPath (Join-Path $installDir "runtime\$filename")) {
            throw "The installed QA build unexpectedly includes $filename"
        }
    }

    # Observe the real installed launcher and Gecko process. This headless
    # smoke test does not replace interactive Windows acceptance.
    $env:MOZ_HEADLESS = '1'
    $process = Start-Process -FilePath $launcher -PassThru
    $gecko = $null
    $compatibility = Join-Path $profile 'compatibility.ini'
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            $gecko = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($process.Id)" |
                Where-Object { $_.ExecutablePath -eq $browser } | Select-Object -First 1
            if ($gecko -and (Test-Path -LiteralPath $compatibility)) { break }
            if ($process.HasExited) { throw "The Zoar launcher exited before Gecko initialized" }
            Start-Sleep -Milliseconds 500
        } while ([DateTime]::UtcNow -lt $deadline)
        if (!$gecko -or !$gecko.CommandLine.Contains($profile) -or
            !(Test-Path -LiteralPath $compatibility)) {
            throw 'Gecko did not initialize the expected isolated Zoar profile'
        }
        Write-Output "Installed launcher started Gecko with Zoar’s isolated profile"
    } finally {
        if ($gecko) { Stop-Process -Id $gecko.ProcessId -ErrorAction SilentlyContinue }
        if (!$process.WaitForExit(15000)) { Stop-Process -Id $process.Id }
        Remove-Item Env:MOZ_HEADLESS
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $running = Get-CimInstance Win32_Process -Filter "Name = 'firefox.exe'" |
            Where-Object { $_.ExecutablePath -eq $browser } | Select-Object -First 1
        if (!$running) { break }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($running) { throw 'The isolated browser process group did not exit' }

    # 1. Verify elevated CI runner token is strictly rejected by native Windows MCP (fail-closed elevation gate).
    Write-Output ("CI runner token context: " + [ZoarWindowsInspector]::DescribeCurrentToken())
    $elevCheck = & $pipeHelper check-profile --path $profile 2>&1
    if ($LASTEXITCODE -eq 0) {
        throw "Elevated CI runner token was unexpectedly accepted by zoar-mcp-pipe.exe: $elevCheck"
    }
    Write-Output "PASS elevated Administrator runner token rejected fail-closed ($elevCheck)"

    # 2. Execute native Windows named-pipe Go tests, sidecar tests, and packaged Windows G5 harness
    #    inside an authentic unelevated Medium-Integrity (LUA_TOKEN, TokenElevation=0) child process.
    $goTestDir = Join-Path $env:GITHUB_WORKSPACE 'packaging\windows\mcp-pipe'
    $goLog = Join-Path $logs 'windows-mcp-pipe-go-tests.log'
    $goCode = [ZoarWindowsInspector]::RunUnelevated("`"$env:ZOAR_GO`" test -v ./...", $goTestDir, $goLog)
    Get-Content -LiteralPath $goLog | Write-Output
    if ($goCode -ne 0) { throw "Unelevated Windows MCP named-pipe Go tests failed ($goCode)" }

    Push-Location (Join-Path $env:GITHUB_WORKSPACE 'mcp-server')
    try {
        npm ci --ignore-scripts --no-audit --no-fund
        npm test 2>&1 | Tee-Object -FilePath (Join-Path $logs 'windows-mcp-sidecar-tests.log')
        if ($LASTEXITCODE -ne 0) { throw "Windows MCP sidecar tests failed ($LASTEXITCODE)" }
    } finally {
        Pop-Location
    }

    $pyExe = (Get-Command python.exe).Source
    $g5Script = Join-Path $env:GITHUB_WORKSPACE 'tests\mcp_production_windows.py'
    $g5Log = Join-Path $logs 'windows-mcp-g5.log'
    $g5Code = [ZoarWindowsInspector]::RunUnelevated("`"$pyExe`" `"$g5Script`" `"$launcher`" `"$logs`"", $env:GITHUB_WORKSPACE, $g5Log)
    Get-Content -LiteralPath $g5Log | Write-Output
    if ($g5Code -ne 0) { throw "Unelevated Windows MCP G5 native validation failed ($g5Code)" }
    Write-Output 'PASS native Windows MCP elevation gate, named-pipe Go tests, sidecar tests, and packaged G5 harness'

    # Simulate an upgrade from an older installation whose desktop shortcut lacked
    # IconLocation and AppUserModelID, verifying silent upgrade repairs it while preserving profile data.
    $marker = Join-Path $profile 'ci-profile-marker'
    Set-Content -LiteralPath $marker -Value 'keep'
    $shell = New-Object -ComObject WScript.Shell
    $staleLink = $shell.CreateShortcut($desktopShortcut)
    $staleLink.TargetPath = $launcher
    $staleLink.IconLocation = "$launcher,0"
    $staleLink.Save()
    Invoke-Installer $installer
    if (!(Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'Upgrade removed the profile marker' }
    [ZoarWindowsInspector]::AssertExeIconsMatchIco($launcher, $iconFile, @(1))
    [ZoarWindowsInspector]::AssertExeIconsMatchIco($browser, $iconFile, @(1, 2, 3, 4, 5, 32512))
    Assert-ZoarShortcut $startMenu $launcher $iconFile
    Assert-ZoarShortcut $desktopShortcut $launcher $iconFile
    $regAumidAfterUpgrade = Get-ItemPropertyValue -Path $taskbarRegPath -Name $runtimeDir -ErrorAction Stop
    if ($regAumidAfterUpgrade -ne 'ZoarBrowser.PureFocus') {
        throw "TaskBarIDs registry AUMID lost on upgrade: '$regAumidAfterUpgrade'"
    }
    Write-Output 'PASS upgrade refreshed legacy desktop shortcut, preserved PE icons, AUMID, and profile'

    Invoke-Installer $uninstaller
    if ((Test-Path -LiteralPath $launcher) -or (Test-Path -LiteralPath $startMenu) -or
        (Test-Path -LiteralPath $desktopShortcut) -or
        !(Test-Path -LiteralPath $marker -PathType Leaf)) {
        throw 'Uninstall did not remove the application shortcuts and preserve the Zoar profile'
    }
    if ((Test-Path -LiteralPath $taskbarRegPath) -and
        ($null -ne (Get-ItemProperty -Path $taskbarRegPath -Name $runtimeDir -ErrorAction SilentlyContinue))) {
        throw 'Uninstall left Zoar TaskBarIDs registry value behind'
    }
    Write-Output 'PASS per-user install, headless launch, upgrade, icon/AUMID verification, and profile-preserving uninstall'
}

Test-InstalledPackage 2>&1 | Tee-Object -FilePath (Join-Path $logs 'windows-installer-smoke.log')
