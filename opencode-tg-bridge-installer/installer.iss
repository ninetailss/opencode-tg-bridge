; OpenCode TG Bridge — единый классический установщик (Inno Setup 7).
; Сборка: ISCC.exe /DAppVersion=1.1.0 installer.iss
; Результат: dist\OpenCode-TG-Bridge-Installer-v1.1.0.exe

#ifndef AppVersion
  #define AppVersion "1.1.0"
#endif

#ifndef DistDir
  #define DistDir "dist\OpenCode-TG-Bridge-Setup"
#endif

[Setup]
AppId={{8F3C1D6A-2B7E-4C9F-A1D4-5E6F7A8B9C0D}
AppName=OpenCode TG Bridge
AppVersion={#AppVersion}
AppVerName=OpenCode TG Bridge {#AppVersion}
AppPublisher=OpenCode Community
AppComments=Telegram-бот + мобильное веб-приложение для управления OpenCode
DefaultDirName={localappdata}\Programs\OpenCodeTGBridge
DefaultGroupName=OpenCode TG Bridge
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=dist
OutputBaseFilename=OpenCode-TG-Bridge-Installer-v{#AppVersion}
SetupIconFile=launcher\app.ico
UninstallDisplayIcon={app}\launcher\app.ico
UninstallDisplayName=OpenCode TG Bridge
WizardStyle=modern dark hidebevels includetitlebar
WizardBackColor=#0A0A0B
WizardImageFile=launcher\installer-wizard.png
WizardSmallImageFile=launcher\installer-small.png
WizardImageBackColor=#0A0A0B
WizardSmallImageBackColor=#0A0A0B
Compression=lzma2/max
SolidCompression=yes
CreateUninstallRegKey=no
DisableWelcomePage=no
SetupLogging=yes

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"

[Tasks]
Name: "desktopicon"; Description: "Создать ярлык на Рабочем столе"; GroupDescription: "Дополнительные ярлыки:"; Flags: checkedonce
Name: "startmenuicon"; Description: "Создать ярлык в меню «Пуск»"; GroupDescription: "Дополнительные ярлыки:"; Flags: checkedonce

[Files]
Source: "{#DistDir}\OpenCode-TG-Bridge-Setup.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#DistDir}\Start-Installer.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#DistDir}\README.md"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist
Source: "{#DistDir}\installer\*"; DestDir: "{app}\installer"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#DistDir}\launcher\*"; DestDir: "{app}\launcher"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#DistDir}\payload\*"; DestDir: "{app}\payload"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\OpenCode TG Bridge"; Filename: "{app}\OpenCode-TG-Bridge-Setup.exe"; WorkingDir: "{app}"; IconFilename: "{app}\launcher\app.ico"; Comment: "OpenCode TG Bridge — Setup & Control"; Tasks: startmenuicon
Name: "{autodesktop}\OpenCode TG Bridge"; Filename: "{app}\OpenCode-TG-Bridge-Setup.exe"; WorkingDir: "{app}"; IconFilename: "{app}\launcher\app.ico"; Comment: "OpenCode TG Bridge — Setup & Control"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: string; ValueName: "DisplayName"; ValueData: "OpenCode TG Bridge"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: string; ValueName: "DisplayVersion"; ValueData: "{#AppVersion}"
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: string; ValueName: "Publisher"; ValueData: "OpenCode Community"
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: string; ValueName: "DisplayIcon"; ValueData: "{app}\OpenCode-TG-Bridge-Setup.exe"
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: string; ValueName: "InstallLocation"; ValueData: "{app}"
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: string; ValueName: "UninstallString"; ValueData: """{app}\unins000.exe"""
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: string; ValueName: "QuietUninstallString"; ValueData: """{app}\unins000.exe"" /SILENT"
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: dword; ValueName: "NoModify"; ValueData: "1"
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge"; ValueType: dword; ValueName: "NoRepair"; ValueData: "1"

[Run]
Filename: "{app}\OpenCode-TG-Bridge-Setup.exe"; Description: "Запустить OpenCode TG Bridge"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent

[Code]
var
  RemoveBridgeData: Boolean;

function InitializeUninstall(): Boolean;
var
  Answer: Integer;
begin
  RemoveBridgeData := True;
  if not UninstallSilent then
  begin
    Answer := MsgBox(
      'Удалить также настройки и данные моста OpenCode TG Bridge?' + #13#10 + #13#10 +
      'Будут остановлены фоновые процессы моста, удалены каталог ~/.config/opencode/tg-bridge, плагин автозапуска tg-autostart.ts, ярлыки и служебные файлы мастера.' + #13#10 + #13#10 +
      'Нажмите «Нет», чтобы сохранить настройки и данные моста.',
      mbConfirmation, MB_YESNO or MB_DEFBUTTON1);
    RemoveBridgeData := (Answer = IDYES);
  end;
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  CleanupScript: String;
  Params: String;
  ResultCode: Integer;
begin
  if CurUninstallStep = usUninstall then
  begin
    CleanupScript := ExpandConstant('{app}\launcher\uninstall-cleanup.ps1');
    if FileExists(CleanupScript) then
    begin
      Params := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + CleanupScript + '" -InstallDir "' + ExpandConstant('{app}') + '" -RemoveShortcuts';
      if RemoveBridgeData then
        Params := Params + ' -RemoveBridgeData';
      Exec('powershell.exe', Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    end;
  end;
end;
