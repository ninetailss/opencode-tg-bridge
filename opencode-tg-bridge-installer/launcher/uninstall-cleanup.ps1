# OpenCode TG Bridge — аккуратная очистка при деинсталляции через Inno Setup.
# Останавливает фоновый мост и мастер, при необходимости удаляет данные моста,
# плагин автозапуска, ярлыки и служебный каталог мастера.
param(
  [string]$InstallDir = '',
  [switch]$RemoveBridgeData,
  [switch]$RemoveShortcuts
)

$ErrorActionPreference = 'SilentlyContinue'

function Stop-ProcessTree([int]$ProcessId) {
  if ($ProcessId -le 0) { return }
  try { & taskkill.exe /PID $ProcessId /T /F 2>$null | Out-Null } catch {}
}

function Get-HomeDir {
  if ($env:OC_TG_HOME) { return $env:OC_TG_HOME }
  if ($env:USERPROFILE) { return $env:USERPROFILE }
  return [Environment]::GetFolderPath('UserProfile')
}

$HomeDir = Get-HomeDir
$BridgeDir = Join-Path $HomeDir '.config\opencode\tg-bridge'
$PluginPath = Join-Path $HomeDir '.config\opencode\plugins\tg-autostart.ts'

if ($InstallDir) {
  try {
    $needle = (Join-Path $InstallDir 'installer\server.js').ToLowerInvariant()
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains($needle) } |
      ForEach-Object { Stop-ProcessTree ([int]$_.ProcessId) }
  } catch {}
}

if ($RemoveBridgeData) {
  $pids = New-Object System.Collections.Generic.HashSet[int]

  try {
    $pidFile = Join-Path $BridgeDir 'tg-bridge.pid'
    if (Test-Path -LiteralPath $pidFile) {
      $info = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
      if ($info -and $info.pid) { [void]$pids.Add([int]$info.pid) }
    }
  } catch {}

  try {
    $stateFile = Join-Path $BridgeDir 'state.json'
    if (Test-Path -LiteralPath $stateFile) {
      $st = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
      if ($st -and $st.tunnel -and $st.tunnel.pid) { [void]$pids.Add([int]$st.tunnel.pid) }
    }
  } catch {}

  try {
    $envPath = Join-Path $BridgeDir '.env'
    if (Test-Path -LiteralPath $envPath) {
      $raw = Get-Content -LiteralPath $envPath -Raw
      if ($raw -match '(?m)^\s*WEBAPP_PORT\s*=\s*(\d+)') {
        $port = [int]$Matches[1]
        $resp = Invoke-WebRequest -UseBasicParsing -Uri ("http://127.0.0.1:{0}/healthz" -f $port) -TimeoutSec 1
        if ($resp.StatusCode -eq 200) {
          $hj = $resp.Content | ConvertFrom-Json
          if ($hj -and $hj.pid) { [void]$pids.Add([int]$hj.pid) }
        }
      }
    }
  } catch {}

  try {
    $needle = $BridgeDir.ToLowerInvariant()
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains($needle) } |
      ForEach-Object { [void]$pids.Add([int]$_.ProcessId) }
  } catch {}

  foreach ($procId in $pids) { Stop-ProcessTree $procId }
  if ($pids.Count -gt 0) { Start-Sleep -Milliseconds 500 }

  for ($i = 0; $i -lt 4; $i++) {
    if (-not (Test-Path -LiteralPath $BridgeDir)) { break }
    try { Remove-Item -LiteralPath $BridgeDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}
    if (Test-Path -LiteralPath $BridgeDir) { Start-Sleep -Milliseconds 350 }
  }

  try {
    if (Test-Path -LiteralPath $PluginPath) {
      $content = Get-Content -LiteralPath $PluginPath -Raw
      if ($content -match 'tg-bridge|tg-autostart') {
        Remove-Item -LiteralPath $PluginPath -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}

  $dataDir = $null
  if ($env:OC_TG_INSTALLER_DATA) {
    $dataDir = $env:OC_TG_INSTALLER_DATA
  } elseif ($env:OC_TG_HOME) {
    $dataDir = Join-Path $env:OC_TG_HOME '.opencode-tg-installer'
  } else {
    $local = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath('LocalApplicationData') }
    $dataDir = Join-Path $local 'OpenCodeTGBridge\installer'
  }
  if ($dataDir -and (Test-Path -LiteralPath $dataDir)) {
    try { Remove-Item -LiteralPath $dataDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}
  }
}

if ($RemoveShortcuts) {
  $desktopDir = $null
  if ($env:OC_TG_DESKTOP_DIR) {
    $desktopDir = $env:OC_TG_DESKTOP_DIR
  } elseif ($env:OC_TG_HOME) {
    $desktopDir = Join-Path $HomeDir 'Desktop'
  } else {
    $desktopDir = [Environment]::GetFolderPath('Desktop')
    if (-not $desktopDir) { $desktopDir = Join-Path $HomeDir 'Desktop' }
  }

  $startMenuDir = $null
  if ($env:OC_TG_START_MENU_DIR) {
    $startMenuDir = $env:OC_TG_START_MENU_DIR
  } elseif ($env:OC_TG_HOME) {
    $startMenuDir = Join-Path $HomeDir 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs'
  } else {
    $appData = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $HomeDir 'AppData\Roaming' }
    $startMenuDir = Join-Path $appData 'Microsoft\Windows\Start Menu\Programs'
  }

  foreach ($dir in @($desktopDir, $startMenuDir)) {
    if (-not $dir) { continue }
    $lnk = Join-Path $dir 'OpenCode TG Bridge.lnk'
    if (Test-Path -LiteralPath $lnk) {
      try { Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue } catch {}
    }
  }
}

exit 0
