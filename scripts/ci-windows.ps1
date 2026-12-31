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

function Invoke-Installer($File) {
    $result = Start-Process -FilePath $File -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -Wait -PassThru
    if ($result.ExitCode -ne 0) {
        throw "$File returned $($result.ExitCode)"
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
    if ((Test-Path -LiteralPath $installDir) -or (Test-Path -LiteralPath $profile)) {
        throw 'The Windows smoke test requires a fresh runner'
    }
    Invoke-Installer $installer
    $launcher = Join-Path $installDir 'zoar-browser.exe'
    $browser = Join-Path $installDir 'runtime\firefox.exe'
    $uninstaller = Join-Path $installDir 'unins000.exe'
    $startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Zoar Browser\Zoar Browser.lnk'
    if (!(Test-Path -LiteralPath $launcher -PathType Leaf) -or
        !(Test-Path -LiteralPath $uninstaller -PathType Leaf) -or
        !(Test-Path -LiteralPath $startMenu -PathType Leaf)) {
        throw "Installer did not create the expected per-user application and Start Menu folder"
    }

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

    $marker = Join-Path $profile 'ci-profile-marker'
    Set-Content -LiteralPath $marker -Value 'keep'
    Invoke-Installer $installer
    if (!(Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'Reinstall removed the profile marker' }
    Invoke-Installer $uninstaller
    if ((Test-Path -LiteralPath $launcher) -or (Test-Path -LiteralPath $startMenu) -or
        !(Test-Path -LiteralPath $marker -PathType Leaf)) {
        throw 'Uninstall did not remove the application shortcut and preserve the Zoar profile'
    }
    Write-Output 'PASS per-user install, headless launch, reinstall and profile-preserving uninstall'
}

Test-InstalledPackage 2>&1 | Tee-Object -FilePath (Join-Path $logs 'windows-installer-smoke.log')
