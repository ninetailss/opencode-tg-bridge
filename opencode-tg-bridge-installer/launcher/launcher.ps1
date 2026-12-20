# OpenCode TG Bridge — Setup & Control launcher (Windows PowerShell 5.1+ / PowerShell 7+)
# Запускает локальный сервер мастера и открывает его в отдельном чистом окне Edge/Chrome (--app).
[CmdletBinding()]
param(
  [switch]$NoBrowser,
  [switch]$ForceWizard,
  [switch]$Uninstall,
  [switch]$Console,
  [switch]$NoPrompt,
  [int]$Port = 0,
  [int]$IdleMs = 0
)

$ErrorActionPreference = 'Stop'
$LauncherDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $LauncherDir
$InstallerDir = Join-Path $Root 'installer'
$ServerJs = Join-Path $InstallerDir 'server.js'
$DataDir = if ($env:OC_TG_INSTALLER_DATA) { $env:OC_TG_INSTALLER_DATA } else { Join-Path $env:LOCALAPPDATA 'OpenCodeTGBridge\installer' }
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Force -Path $DataDir | Out-Null }
$LogFile = Join-Path $DataDir 'launcher.log'

function Write-Log([string]$Message) {
  try { Add-Content -Path $LogFile -Value ("{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message) -Encoding UTF8 } catch {}
}

function Show-Message([string]$Text, [string]$Title = 'OpenCode TG Bridge', [string]$Icon = 'Information') {
  Write-Log ("MESSAGE [$Icon]: " + ($Text -replace "`r?`n", ' | '))
  if ($Console) {
    Write-Host $Text
    return
  }
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($Text, $Title, [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::$Icon) | Out-Null
  } catch {}
}

function Fail([string]$Text, [string]$Title = 'OpenCode TG Bridge') {
  Write-Log ("ERROR: " + ($Text -replace "`r?`n", ' | '))
  if ($Console) {
    Write-Host $Text -ForegroundColor Red
  } else {
    try {
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.MessageBox]::Show($Text, $Title, [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
    } catch {}
  }
  exit 1
}

function Find-Node {
  try {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) { return $cmd.Source }
  } catch {}
  $candidates = @()
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'nodejs\node.exe') }
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe') }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe') }
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  return $null
}

function Find-Winget {
  try {
    $cmd = Get-Command winget.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
  } catch {}
  $alias = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\winget.exe'
  if (Test-Path -LiteralPath $alias) { return $alias }
  return $null
}

function Install-NodeViaWinget {
  $winget = Find-Winget
  if (-not $winget) {
    Show-Message "winget не найден.`n`nУстановите Node.js LTS вручную с официального сайта:`nhttps://nodejs.org/en/download`n`nПосле установки снова запустите Start-Installer.bat." 'OpenCode TG Bridge — установка Node.js' 'Warning'
    try { Start-Process 'https://nodejs.org/en/download' } catch {}
    return $false
  }
  Write-Log "Запуск winget install OpenJS.NodeJS.LTS ($winget)…"
  $wargs = @('install', '--id', 'OpenJS.NodeJS.LTS', '--exact', '--accept-package-agreements', '--accept-source-agreements', '--silent')
  $code = -1
  try {
    if ($Console) {
      & $winget @wargs
      $code = $LASTEXITCODE
    } else {
      # Показываем отдельное консольное окно с прогрессом winget
      try {
        $p = Start-Process -FilePath $winget -ArgumentList $wargs -Wait -PassThru -WindowStyle Normal
        $code = $p.ExitCode
      } catch {
        Write-Log ("Start-Process winget failed: " + $_.Exception.Message + "; fallback to direct call")
        & $winget @wargs
        $code = $LASTEXITCODE
      }
    }
  } catch {
    Write-Log ("winget error: " + $_.Exception.Message)
  }
  Write-Log "winget завершён с кодом $code"
  return $true
}

function Get-NodeMajor([string]$NodeExe) {
  try {
    $v = (& $NodeExe --version 2>$null | Select-Object -First 1)
    if ($v -match '^v?(\d+)') { return [int]$Matches[1] }
  } catch {}
  return 0
}

function Get-FreeTcpPort {
  $listener = $null
  try {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
  } finally {
    if ($listener) { try { $listener.Stop() } catch {} }
  }
}

function New-LaunchToken {
  $bytes = New-Object byte[] 18
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Find-Browser {
  $pf = $env:ProgramFiles
  $pf86 = ${env:ProgramFiles(x86)}
  $local = $env:LOCALAPPDATA
  $candidates = @()
  if ($pf) { $candidates += (Join-Path $pf 'Google\Chrome\Application\chrome.exe') }
  if ($pf86) { $candidates += (Join-Path $pf86 'Google\Chrome\Application\chrome.exe') }
  if ($local) { $candidates += (Join-Path $local 'Google\Chrome\Application\chrome.exe') }
  if ($pf86) { $candidates += (Join-Path $pf86 'Microsoft\Edge\Application\msedge.exe') }
  if ($pf) { $candidates += (Join-Path $pf 'Microsoft\Edge\Application\msedge.exe') }
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  return $null
}

# ---------------------------------------------------------------------------
# 1. Проверяем наличие Node.js; если нет — предлагаем установку через winget
# ---------------------------------------------------------------------------
if (-not (Test-Path -LiteralPath $ServerJs)) {
  Fail ("Не найден файл мастера:`n$ServerJs`n`nРаспакуйте дистрибутив полностью и запустите Start-Installer.bat из корня папки.")
}

$node = Find-Node
$nodeMajor = if ($node) { Get-NodeMajor $node } else { 0 }
if (-not $node -or $nodeMajor -lt 20) {
  $reason = if (-not $node) { 'Node.js не найден на этом компьютере.' } else { "Найден устаревший Node.js $(& $node --version) — требуется версия 20 или новее." }
  $question = "$reason`n`nУстановить автоматически через winget (OpenJS.NodeJS.LTS)?`nПосле установки мастер запустится сам."
  $ans = 'No'
  if ($NoPrompt) {
    $ans = 'No'
  } elseif ($Console) {
    $r = Read-Host ($reason + ' Установить OpenJS.NodeJS.LTS через winget? (y/n)')
    if ($r -match '^(y|yes|д|да)$') { $ans = 'Yes' }
  } else {
    try {
      Add-Type -AssemblyName System.Windows.Forms
      $res = [System.Windows.Forms.MessageBox]::Show($question, 'OpenCode TG Bridge — требуется Node.js', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)
      if ($res -eq [System.Windows.Forms.DialogResult]::Yes) { $ans = 'Yes' }
    } catch { $ans = 'Yes' }
  }
  if ($ans -ne 'Yes') {
    Write-Log 'Пользователь отказался от установки Node.js — выход.'
    if (-not $node) { Show-Message "Без Node.js мастер не сможет запуститься.`nУстановите Node.js LTS вручную: https://nodejs.org/en/download" 'OpenCode TG Bridge' 'Information' }
    exit 0
  }
  Write-Log 'Node.js не найден/устарел — запускаем установку через winget install OpenJS.NodeJS.LTS'
  $ran = Install-NodeViaWinget
  if (-not $ran) { exit 1 }
  $node = Find-Node
  if (-not $node) {
    # Иногда winget ставит Node в другое место — пробуем найти через where.exe
    try {
      $whereNode = (& where.exe node.exe 2>$null | Select-Object -First 1)
      if ($whereNode -and (Test-Path -LiteralPath $whereNode)) { $node = $whereNode }
    } catch {}
  }
  if (-not $node) {
    Fail "Node.js установлен, но ещё не виден в системе.`nЗакройте это окно и запустите Start-Installer.bat ещё раз (возможно, потребуется перезагрузка)."
  }
  $nodeMajor = Get-NodeMajor $node
  if ($nodeMajor -lt 20) { Fail "Установленная версия Node.js слишком старая ($(& $node --version)). Требуется Node.js 20+." }
}
Write-Log "Node.js: $node ($(& $node --version))"

# ---------------------------------------------------------------------------
# 2. Определяем режим: Dashboard (уже установлено) или Wizard
# ---------------------------------------------------------------------------
function Test-BridgeInstalled {
  try {
    $homeDir = if ($env:OC_TG_HOME) { $env:OC_TG_HOME } else { $env:USERPROFILE }
    $bridgeDir = Join-Path $homeDir '.config\opencode\tg-bridge'
    $envFile = Join-Path $bridgeDir '.env'
    if (-not (Test-Path -LiteralPath (Join-Path $bridgeDir 'src\index.js'))) { return $false }
    if (-not (Test-Path -LiteralPath $envFile)) { return $false }
    $raw = Get-Content -LiteralPath $envFile -Raw -ErrorAction SilentlyContinue
    $tok = if ($raw -match '(?m)^\s*TELEGRAM_BOT_TOKEN\s*=\s*(.+)$') { $Matches[1].Trim() } else { '' }
    $uid = if ($raw -match '(?m)^\s*ALLOWED_USER_ID\s*=\s*(\d+)') { $Matches[1].Trim() } else { '' }
    $key = if ($raw -match '(?m)^\s*WEBAPP_ACCESS_KEY\s*=\s*(.+)$') { $Matches[1].Trim() } else { '' }
    return ($tok.Length -ge 20 -and $uid.Length -gt 0 -and $key.Length -ge 16)
  } catch {
    return $false
  }
}

$launchMode = if ($Uninstall) { 'uninstall' } elseif ($ForceWizard) { 'wizard' } elseif (Test-BridgeInstalled) { 'dashboard' } else { 'wizard' }
$token = New-LaunchToken
$port = if ($Port -gt 0) { $Port } else { Get-FreeTcpPort }

# ---------------------------------------------------------------------------
# 3. Запускаем локальный сервер мастера (127.0.0.1, случайный порт и токен)
# ---------------------------------------------------------------------------
$serverOut = Join-Path $DataDir 'server.out.log'
try { Set-Content -Path $serverOut -Value '' -Encoding UTF8 -ErrorAction SilentlyContinue } catch {}

$serverArgs = @('"' + $ServerJs + '"', '--port', [string]$port, '--token', $token, '--log-file', '"' + $serverOut + '"')
if ($IdleMs -gt 0) { $serverArgs += @('--idle-ms', [string]$IdleMs) }
if ($Uninstall) { $serverArgs += '--uninstall' }

Write-Log "Запуск сервера мастера: $node $($serverArgs -join ' ') (режим $launchMode)"
$serverProc = $null
try {
  # Без -RedirectStandardOutput: ShellExecute создаёт независимый скрытый процесс без наследования pipe-хендлов,
  # поэтому вызывающий cmd/bat завершается сразу, а сервер пишет свой лог через --log-file.
  $serverProc = Start-Process -FilePath $node -ArgumentList $serverArgs -WorkingDirectory $InstallerDir -WindowStyle Hidden -PassThru
} catch {
  Fail ("Не удалось запустить локальный сервер мастера:`n" + $_.Exception.Message)
}

$ready = $false
$health = $null
for ($i = 0; $i -lt 80; $i++) {
  Start-Sleep -Milliseconds 250
  try {
    $resp = Invoke-WebRequest -UseBasicParsing -Uri ("http://127.0.0.1:{0}/healthz" -f $port) -TimeoutSec 1
    if ($resp.StatusCode -eq 200) {
      $health = $resp.Content | ConvertFrom-Json
      $ready = $true
      break
    }
  } catch {}
  if ($serverProc -and $serverProc.HasExited) { break }
}
if (-not $ready) {
  $errText = ''
  try { $errText = (Get-Content -LiteralPath $serverOut -Raw -ErrorAction SilentlyContinue) } catch {}
  if ($errText.Length -gt 900) { $errText = $errText.Substring($errText.Length - 900) }
  Fail ("Локальный сервер мастера не запустился на порту $port.`n`n$($errText.Trim())`n`nПроверьте логи: $DataDir")
}

# Уточняем режим по фактическому состоянию (healthz.installed)
if ($Uninstall) { $launchMode = 'uninstall' }
elseif ($ForceWizard) { $launchMode = 'wizard' }
elseif ($health -and $health.installed) { $launchMode = 'dashboard' }
else { $launchMode = 'wizard' }

$url = "http://127.0.0.1:$port/?t=$token&mode=$launchMode"
try {
  $session = @{ port = $port; token = $token; url = $url; mode = $launchMode; pid = $serverProc.Id; startedAt = (Get-Date).ToString('o') } | ConvertTo-Json -Compress
  Set-Content -LiteralPath (Join-Path $DataDir 'last-session.json') -Value $session -Encoding UTF8
} catch {}
Write-Log "Сервер готов: http://127.0.0.1:$port (режим $launchMode, PID $($serverProc.Id))"

if ($NoBrowser) {
  Write-Output ("OPENCODE_TG_INSTALLER_READY " + $url)
  exit 0
}

# ---------------------------------------------------------------------------
# 4. Открываем мастер в отдельном чистом окне Edge/Chrome (--app, без адресной строки)
# ---------------------------------------------------------------------------
$browser = Find-Browser
$profileDir = Join-Path $DataDir 'app-profile'
if (-not (Test-Path -LiteralPath $profileDir)) { New-Item -ItemType Directory -Force -Path $profileDir | Out-Null }

if ($browser) {
  $winW = 980
  $winH = 720
  $posX = 120
  $posY = 80
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $posX = [Math]::Max($area.Left, [int]($area.Left + [Math]::Floor(($area.Width - $winW) / 2)))
    $posY = [Math]::Max($area.Top, [int]($area.Top + [Math]::Floor(($area.Height - $winH) / 2)))
  } catch {}
  $browserArgs = @(
    "--app=$url",
    "--window-size=$winW,$winH",
    "--window-position=$posX,$posY",
    "--user-data-dir=`"$profileDir`"",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate,msEdgeTranslate",
    "--disable-background-mode",
    "--disable-extensions"
  )
  Write-Log ("Открываем окно приложения: $browser --app=... (окно ${winW}x${winH})")
  try {
    Start-Process -FilePath $browser -ArgumentList $browserArgs | Out-Null
  } catch {
    Write-Log ("Не удалось запустить браузер в режиме --app: " + $_.Exception.Message + "; открываем URL по умолчанию")
    Start-Process $url | Out-Null
  }
} else {
  Write-Log 'Edge/Chrome не найден — открываем в браузере по умолчанию'
  Start-Process $url | Out-Null
}
exit 0
