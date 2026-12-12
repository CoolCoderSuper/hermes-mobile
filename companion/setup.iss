[Setup]
AppId={{56386CB3-2EC3-4CC5-8251-DCCF4D931157}
AppName=Hermes Mobile
AppVersion={#AppVersion}
AppPublisher=Joseph Guenther
AppMutex=HermesMobile-56386cb3-2ec3-4cc5-8251-dccf4d931157,wails-app-56386cb3-2ec3-4cc5-8251-dccf4d931157sim
DefaultDirName={localappdata}\Programs\Hermes Mobile
DisableProgramGroupPage=yes
UsePreviousTasks=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
SetupIconFile=hermes.ico
UninstallDisplayIcon={app}\HermesMobile.exe
OutputDir=..\dist
OutputBaseFilename=Hermes-Mobile-Setup
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=no
MinVersion=10.0

[Tasks]
Name: "autostart"; Description: "Start Hermes Mobile in the system tray when I sign in"

[Files]
Source: "..\dist\windows\HermesMobile.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\windows\Notices.txt"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
Type: files; Name: "{app}\node.exe"; Check: LegacyRelay
Type: files; Name: "{app}\relay.mjs"; Check: LegacyRelay

[Icons]
Name: "{userprograms}\Hermes Mobile"; Filename: "{app}\HermesMobile.exe"

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "HermesMobile"; ValueData: """{app}\HermesMobile.exe"" --background"; Flags: uninsdeletevalue; Tasks: autostart
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "HermesMobile"; Flags: deletevalue; Tasks: not autostart

[Run]
Filename: "{app}\HermesMobile.exe"; Description: "Pair a phone"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: files; Name: "{localappdata}\Hermes Mobile\devices.json"

[Code]
function LegacyRelay: Boolean;
begin
  Result := FileExists(ExpandConstant('{app}\HermesMobile.exe')) and FileExists(ExpandConstant('{app}\relay.mjs'));
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Shortcut, Arguments: String;
  Shell, Link: Variant;
begin
  if CurStep <> ssPostInstall then exit;
  Shortcut := ExpandConstant('{userstartup}\Hermes Mobile OpenTunnel.lnk');
  if not FileExists(Shortcut) then exit;
  Shell := CreateOleObject('WScript.Shell');
  Link := Shell.CreateShortcut(Shortcut);
  Arguments := Link.Arguments;
  if Pos('\scripts\start-opentunnel-background.ps1"', Lowercase(Arguments)) > 0 then
    DeleteFile(Shortcut);
end;

