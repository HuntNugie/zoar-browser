param(
    [Parameter(Mandatory)][ValidateSet('install', 'inspect', 'launch')][string]$Mode,
    [Parameter(Mandatory)][string]$Output,
    [string]$Installer,
    [Parameter(Mandatory)][string]$Product
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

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

function Wait-SetupControl($Process, $Name, $Seconds = 45) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Name)
    do {
        $Process.Refresh()
        if ($Process.HasExited) { throw "Zoar Setup exited ($($Process.ExitCode)) while waiting for $Name" }
        if ($Process.MainWindowHandle -ne 0) {
            $window = [Windows.Automation.AutomationElement]::FromHandle($Process.MainWindowHandle)
            $control = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
            if ($null -ne $control -and $control.Current.IsEnabled -and !$control.Current.IsOffscreen) {
                return $control
            }
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Zoar Setup did not expose accessible control $Name"
}

function Save-SetupScreenshot($Process, $File) {
    $window = [Windows.Automation.AutomationElement]::FromHandle($Process.MainWindowHandle)
    $bounds = $window.Current.BoundingRectangle
    $width = [int][Math]::Ceiling($bounds.Width)
    $height = [int][Math]::Ceiling($bounds.Height)
    $bitmap = [Drawing.Bitmap]::new($width, $height)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen([int]$bounds.Left, [int]$bounds.Top, 0, 0, $bitmap.Size)
        $bitmap.Save($File, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

if ($Mode -eq 'install') {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
    $setup = Start-Process -FilePath $Installer -PassThru
    try {
        $continue = Wait-SetupControl $setup 'Continue'
        Save-SetupScreenshot $setup (Join-Path $Output 'rc1-setup-welcome.png')
        $continue.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $desktop = Wait-SetupControl $setup 'Create a desktop shortcut'
        $toggle = $desktop.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
        if ($toggle.Current.ToggleState -eq [Windows.Automation.ToggleState]::Off) { $toggle.Toggle() }
        $install = Wait-SetupControl $setup 'Install'
        Save-SetupScreenshot $setup (Join-Path $Output 'rc1-setup-options.png')
        $install.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $finish = Wait-SetupControl $setup 'Finish' 240
        Save-SetupScreenshot $setup (Join-Path $Output 'rc1-setup-complete.png')
        $finish.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        if (!$setup.WaitForExit(15000) -or $setup.ExitCode -ne 0) { throw 'Zoar Setup did not close successfully' }
        Write-Output 'PASS native WPF setup opened, accessible controls installed RC1, and Finish exited cleanly'
    } finally {
        if (!$setup.HasExited) { $setup.CloseMainWindow() | Out-Null }
    }
    exit
}

$installRoot = Join-Path $env:LOCALAPPDATA 'Programs\Zoar Browser'
$launcher = Join-Path $installRoot 'zoar-browser.exe'
$runtime = Join-Path $installRoot 'runtime'
$icon = Join-Path $installRoot 'zoar-browser.ico'
if ($Mode -eq 'launch') {
    $profile = Join-Path $env:APPDATA 'Zoar Browser\Profiles\default'
    $binary = Join-Path $runtime 'firefox.exe'
    $env:MOZ_HEADLESS = '1'
    $process = Start-Process -FilePath $launcher -PassThru
    $gecko = $null
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            $gecko = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($process.Id)" |
                Where-Object { $_.ExecutablePath -eq $binary } | Select-Object -First 1
            if ($gecko -and (Test-Path -LiteralPath (Join-Path $profile 'compatibility.ini'))) { break }
            if ($process.HasExited) { throw 'The Zoar launcher exited before Gecko initialized' }
            Start-Sleep -Milliseconds 500
        } while ([DateTime]::UtcNow -lt $deadline)
        if (!$gecko -or !$gecko.CommandLine.Contains($profile) -or !(Test-Path -LiteralPath (Join-Path $profile 'compatibility.ini'))) {
            throw 'Gecko did not initialize the expected isolated Zoar profile'
        }
        $compatibility = Get-Content -Raw (Join-Path $profile 'compatibility.ini')
        if ($compatibility -notmatch '20261202012535') { throw 'The launcher used an unexpected compiled Gecko BuildID' }
        Write-Output 'PASS installed launcher started the pinned Gecko with the isolated Zoar profile'
    } finally {
        if ($gecko) { Stop-Process -Id $gecko.ProcessId -ErrorAction SilentlyContinue }
        if (!$process.WaitForExit(15000)) { Stop-Process -Id $process.Id }
        Remove-Item Env:MOZ_HEADLESS
    }
    exit
}

function Get-Sha256Hex($Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        return ([System.BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToUpperInvariant()
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

$reference = Join-Path $Product 'branding\unofficial\firefox.ico'
$expected = Get-Sha256Hex $reference
foreach ($path in $icon, (Join-Path $runtime 'browser\chrome\icons\default\main-window.ico')) {
    if ((Get-Sha256Hex $path) -ne $expected) { throw "Wrong Hidden Path artwork in $path" }
}
$tile = Join-Path $runtime 'browser\VisualElements\VisualElements_150.png'
$expectedTile = Join-Path $Product 'branding\unofficial\VisualElements_150.png'
if ((Get-Sha256Hex $tile) -ne (Get-Sha256Hex $expectedTile)) { throw 'Wrong Hidden Path tile art' }
[ZoarWindowsInspector]::AssertExeIconsMatchIco($launcher, $icon, @(1))
[ZoarWindowsInspector]::AssertExeIconsMatchIco((Join-Path $runtime 'firefox.exe'), $icon, @(1, 2, 3, 4, 5, 32512))
Assert-ZoarShortcut (Join-Path ([Environment]::GetFolderPath('Programs')) 'Zoar Browser\Zoar Browser.lnk') $launcher $icon
Assert-ZoarShortcut (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Zoar Browser.lnk') $launcher $icon
$key = 'HKCU:\Software\Mozilla\Firefox\TaskBarIDs'
if ((Get-ItemPropertyValue -LiteralPath $key -Name $runtime) -ne 'ZoarBrowser.PureFocus') { throw 'Wrong taskbar registration' }
Write-Output 'PASS installed executable and window icons, tile, shortcuts, AppUserModelID and taskbar identity match the approved colored logo'
