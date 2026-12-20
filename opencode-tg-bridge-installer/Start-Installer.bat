@echo off
setlocal
set "ROOT=%~dp0"
set "EXE=%ROOT%OpenCode-TG-Bridge-Setup.exe"

if /i "%~1"=="--console" (
  if not exist "%ROOT%launcher\launcher.ps1" (
    echo [OpenCode TG Bridge] launcher\launcher.ps1 not found. Extract the package completely.
    pause
    exit /b 1
  )
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%launcher\launcher.ps1" -Console
  exit /b %errorlevel%
)

if exist "%EXE%" (
  if /i "%~1"=="--no-browser" (
    "%EXE%" --no-browser
    exit /b %errorlevel%
  )
  if /i "%~1"=="--wizard" (
    start "" "%EXE%" --wizard
    exit /b 0
  )
  if /i "%~1"=="--uninstall" (
    start "" "%EXE%" --uninstall
    exit /b 0
  )
  start "" "%EXE%" %*
  exit /b 0
)

if not exist "%ROOT%launcher\launcher.ps1" (
  echo [OpenCode TG Bridge] launcher\launcher.ps1 not found. Extract the package completely.
  pause
  exit /b 1
)
if /i "%~1"=="--wizard" (
  start "" wscript.exe //nologo "%ROOT%launcher\launch-hidden.vbs" -ForceWizard
  exit /b 0
)
if /i "%~1"=="--uninstall" (
  start "" wscript.exe //nologo "%ROOT%launcher\launch-hidden.vbs" -Uninstall
  exit /b 0
)
if /i "%~1"=="--no-browser" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ROOT%launcher\launcher.ps1" -NoBrowser -NoPrompt
  exit /b %errorlevel%
)
start "" wscript.exe //nologo "%ROOT%launcher\launch-hidden.vbs"
exit /b 0
