; Per-user test installer. The Firefox runtime is private to this application.
[Setup]
AppId={{A877603E-2FB7-494C-97EE-4C24EA9FE544}
AppName=Zoar Browser
AppVersion={#ZoarVersion}
AppPublisher=Zoar Browser Project
DefaultDirName={localappdata}\Programs\Zoar Browser
DisableDirPage=yes
UsePreviousAppDir=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=zoar-browser-{#ZoarVersion}-windows-x86_64-setup
SetupIconFile={#AppIcon}
UninstallDisplayIcon={app}\zoar-browser.exe
WizardStyle=modern
WizardImageFile={#WizardPoster}
WizardSmallImageFile={#WizardLogo}
AppMutex=Local\ZoarBrowserRunning
SetupMutex=Local\ZoarBrowserSetup
CloseApplications=no
RestartApplications=no
Compression=lzma2/fast
SolidCompression=yes

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\Zoar Browser"; Filename: "{app}\zoar-browser.exe"; AppUserModelID: "ZoarBrowser.PureFocus"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if CompareText(ExpandConstant('{app}'),
                 ExpandConstant('{localappdata}\Programs\Zoar Browser')) <> 0 then
    Result := 'Zoar Setup only installs to its dedicated per-user application folder.';
end;
