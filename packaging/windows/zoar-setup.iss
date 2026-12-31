; Transaction engine for the native Zoar Setup frontend.
[Setup]
AppId={{A877603E-2FB7-494C-97EE-4C24EA9FE544}
AppName=Zoar Browser
AppVersion={#ZoarVersion}
AppPublisher=Zoar Browser Project
DefaultDirName={localappdata}\Programs\Zoar Browser
DisableDirPage=yes
UsePreviousAppDir=no
DefaultGroupName=Zoar Browser
DisableProgramGroupPage=yes
UsePreviousGroup=no
UsePreviousTasks=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=zoar-install-engine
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

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Icons]
Name: "{group}\Zoar Browser"; Filename: "{app}\zoar-browser.exe"; AppUserModelID: "ZoarBrowser.PureFocus"
Name: "{userdesktop}\Zoar Browser"; Filename: "{app}\zoar-browser.exe"; Tasks: desktopicon

[Code]
var
  ProgressWindow: HWND;
  ProgressMessage: LongWord;
  LastPercent: Integer;

function RegisterSetupMessage(Name: String): LongWord;
  external 'RegisterWindowMessageW@user32.dll stdcall';
function PostSetupProgress(Window: HWND; Message: LongWord; Percent: WPARAM; Reserved: LPARAM): Boolean;
  external 'PostMessageW@user32.dll stdcall';
function ReadPathAttributes(Name: String): LongWord;
  external 'GetFileAttributesW@kernel32.dll stdcall';
function MulDiv(Number, Numerator, Denominator: Integer): Integer;
  external 'MulDiv@kernel32.dll stdcall';

function InitializeSetup: Boolean;
var
  ProgressName: String;
begin
  Result := True;
  LastPercent := -1;
  ProgressName := ExpandConstant('{param:zoarprogressname|}');
  ProgressWindow := StrToIntDef(ExpandConstant('{param:zoarprogresswindow|0}'), 0);
  if (ProgressWindow > 0) and (Length(ProgressName) = 51) and
     (Copy(ProgressName, 1, 19) = 'Zoar.Setup.Progress') then
    ProgressMessage := RegisterSetupMessage(ProgressName);
end;

procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
var
  Percent: Integer;
begin
  if (ProgressMessage <> 0) and (MaxProgress > 0) then begin
    Percent := MulDiv(CurProgress, 100, MaxProgress);
    if Percent <> LastPercent then begin
      LastPercent := Percent;
      PostSetupProgress(ProgressWindow, ProgressMessage, Percent, 0);
    end;
  end;
end;

function IsReparsePoint(Path: String): Boolean;
var
  Attributes: LongWord;
begin
  Attributes := ReadPathAttributes(Path);
  Result := (Attributes <> $FFFFFFFF) and ((Attributes and $400) <> 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if CompareText(ExpandConstant('{app}'),
                 ExpandConstant('{localappdata}\Programs\Zoar Browser')) <> 0 then
    Result := 'Zoar Setup only installs to its dedicated per-user application folder.'
  else if IsReparsePoint(ExpandConstant('{localappdata}\Programs')) or
          IsReparsePoint(ExpandConstant('{app}')) or
          IsReparsePoint(ExpandConstant('{app}\runtime')) then
    Result := 'Zoar Setup cannot install through a redirected application folder.';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Legacy: String;
  Shell, Link: Variant;
begin
  if CurStep <> ssDone then Exit;
  Legacy := ExpandConstant('{userprograms}\Zoar Browser.lnk');
  if not FileExists(Legacy) or IsReparsePoint(Legacy) then Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(Legacy);
    if CompareText(Link.TargetPath, ExpandConstant('{app}\zoar-browser.exe')) = 0 then
      DeleteFile(Legacy);
  except
    Log('Legacy Start Menu shortcut could not be inspected.');
  end;
end;
