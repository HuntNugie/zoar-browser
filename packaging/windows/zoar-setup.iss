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
UninstallDisplayIcon={app}\zoar-browser.ico
ChangesAssociations=yes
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

[Registry]
; Bind runtime\firefox.exe to Zoar's AppUserModelID so Windows Taskbar matches
; running browser windows to Zoar's Start Menu shortcut and Hidden Path icon.
Root: HKCU; Subkey: "Software\Mozilla\Firefox\TaskBarIDs"; ValueType: string; ValueName: "{app}\runtime"; ValueData: "ZoarBrowser.PureFocus"; Flags: uninsdeletevalue

[Icons]
Name: "{group}\Zoar Browser"; Filename: "{app}\zoar-browser.exe"; IconFilename: "{app}\zoar-browser.ico"; IconIndex: 0; AppUserModelID: "ZoarBrowser.PureFocus"
Name: "{userdesktop}\Zoar Browser"; Filename: "{app}\zoar-browser.exe"; IconFilename: "{app}\zoar-browser.ico"; IconIndex: 0; AppUserModelID: "ZoarBrowser.PureFocus"; Check: ShouldCreateDesktopShortcut

[Code]
var
  ProgressWindow: HWND;
  ProgressMessage: LongInt;
  LastPercent: Integer;

function ReadPathAttributes(Name: String): LongWord;
  external 'GetFileAttributesW@kernel32.dll stdcall';
function MulDiv(Number, Numerator, Denominator: Integer): Integer;
  external 'MulDiv@kernel32.dll stdcall';
procedure SHChangeNotifyPath(EventId: LongInt; Flags: LongWord; Item1: String; Item2: LongInt);
  external 'SHChangeNotify@shell32.dll stdcall';
procedure SHChangeNotifyNull(EventId: LongInt; Flags: LongWord; Item1, Item2: LongInt);
  external 'SHChangeNotify@shell32.dll stdcall';

const
  SHCNE_UPDATEITEM   = $00002000;
  SHCNE_ASSOCCHANGED = $08000000;
  SHCNF_IDLIST       = $0000;
  SHCNF_PATHW        = $0005;

procedure NotifyIconRefresh;
var
  Target: String;
begin
  Target := ExpandConstant('{app}\zoar-browser.exe');
  if FileExists(Target) then SHChangeNotifyPath(SHCNE_UPDATEITEM, SHCNF_PATHW, Target, 0);
  Target := ExpandConstant('{app}\zoar-browser.ico');
  if FileExists(Target) then SHChangeNotifyPath(SHCNE_UPDATEITEM, SHCNF_PATHW, Target, 0);
  Target := ExpandConstant('{app}\runtime\firefox.exe');
  if FileExists(Target) then SHChangeNotifyPath(SHCNE_UPDATEITEM, SHCNF_PATHW, Target, 0);
  Target := ExpandConstant('{group}\Zoar Browser.lnk');
  if FileExists(Target) then SHChangeNotifyPath(SHCNE_UPDATEITEM, SHCNF_PATHW, Target, 0);
  Target := ExpandConstant('{userdesktop}\Zoar Browser.lnk');
  if FileExists(Target) then SHChangeNotifyPath(SHCNE_UPDATEITEM, SHCNF_PATHW, Target, 0);
  SHChangeNotifyNull(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, 0, 0);
end;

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
    ProgressMessage := RegisterWindowMessage(ProgressName);
end;

procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
var
  Percent: Integer;
begin
  if (ProgressMessage <> 0) and (MaxProgress > 0) then begin
    Percent := MulDiv(CurProgress, 100, MaxProgress);
    if Percent <> LastPercent then begin
      LastPercent := Percent;
      PostMessage(ProgressWindow, ProgressMessage, Percent, 0);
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

function ShouldCreateDesktopShortcut: Boolean;
var
  DesktopShortcut: String;
  Shell, Link: Variant;
begin
  if WizardIsTaskSelected('desktopicon') then begin
    Result := True;
    Exit;
  end;
  Result := False;
  DesktopShortcut := ExpandConstant('{userdesktop}\Zoar Browser.lnk');
  if not FileExists(DesktopShortcut) or IsReparsePoint(DesktopShortcut) then Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(DesktopShortcut);
    Result := CompareText(Link.TargetPath, ExpandConstant('{app}\zoar-browser.exe')) = 0;
  except
    Result := False;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Legacy: String;
  Shell, Link: Variant;
begin
  if CurStep <> ssDone then Exit;
  Legacy := ExpandConstant('{userprograms}\Zoar Browser.lnk');
  if FileExists(Legacy) and not IsReparsePoint(Legacy) then begin
    try
      Shell := CreateOleObject('WScript.Shell');
      Link := Shell.CreateShortcut(Legacy);
      if CompareText(Link.TargetPath, ExpandConstant('{app}\zoar-browser.exe')) = 0 then
        DeleteFile(Legacy);
    except
      Log('Legacy Start Menu shortcut could not be inspected.');
    end;
  end;
  NotifyIconRefresh;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usDone then
    SHChangeNotifyNull(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, 0, 0);
end;
