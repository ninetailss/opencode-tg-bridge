# Единая полная пересборка OpenCode TG Bridge.
# Что делает одной командой:
#   0) создаёт резервную копию с меткой времени в ~/.config/opencode/tg-bridge/backups/rebuild-<дата_время>/;
#   1) пересобирает бандлы редактора (esbuild) в public/vendor/, если менялись исходники web/;
#   2) синхронизирует ~/.config/opencode/tg-bridge и плагин автозапуска в payload установщика
#      (строго без личных .env, backups/, bridge.log, state.json, PID-файлов);
#   3) запускает Build-Portable.ps1 → dist\OpenCode-TG-Bridge-Setup\, ZIP и единый установщик
#      dist\OpenCode-TG-Bridge-Installer-v1.0.0.exe (Inno Setup) с проверкой чистоты архива;
#      предыдущие ZIP/установщик сохраняются в dist\backups\;
#   4) прогоняет тесты (npm test; UI-тесты — с -WithUiTests);
#   5) мягко перезапускает живой мост на порту из .env (по умолчанию 4097) через /api/bridge/restart
#      (SSE-клиенты переподключаются автоматически за ~0.35 с).
# Пример: powershell -NoProfile -ExecutionPolicy Bypass -File D:\aiprod\opencodebot\scripts\rebuild-all.ps1
[CmdletBinding()]
param(
  [switch]$SkipTests,
  [switch]$WithUiTests,
  [switch]$SkipWebBuild,
  [switch]$ForceWebBuild,
  [switch]$SkipPayloadDeps,
  [switch]$NoBackup,
  [switch]$NoRestart,
  [int]$KeepBackups = 12,
  [string]$BridgeDir = '',
  [string]$InstallerDir = ''
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
if (-not $InstallerDir) { $InstallerDir = Join-Path $RepoRoot 'opencode-tg-bridge-installer' }
if (-not $BridgeDir) {
  if ($env:TG_BRIDGE_DIR) { $BridgeDir = $env:TG_BRIDGE_DIR }
  else { $BridgeDir = Join-Path $env:USERPROFILE '.config\opencode\tg-bridge' }
}
$PluginPath = Join-Path (Split-Path -Parent $BridgeDir) 'plugins\tg-autostart.ts'
$PayloadDir = Join-Path $InstallerDir 'payload'
$Stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'
$Stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$backupDir = $null

function Write-Step([string]$Text) { Write-Host ("`n==> " + $Text) -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host ("  [OK] " + $Text) -ForegroundColor Green }
function Write-Info([string]$Text) { Write-Host ("  - " + $Text) -ForegroundColor Gray }
function Write-Warn([string]$Text) { Write-Host ("  ! " + $Text) -ForegroundColor Yellow }

function Find-Node {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($c in @((Join-Path $env:ProgramFiles 'nodejs\node.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'))) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  return $null
}

# Запускает внешнюю команду, безопасно объединяя stderr/stdout (PowerShell 5.1 не любит stderr при ErrorActionPreference=Stop).
function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$WorkDir = '') {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $code = 0
  $pushed = $false
  try {
    if ($WorkDir) { Push-Location -LiteralPath $WorkDir; $pushed = $true }
    & $Exe @Arguments 2>&1 | ForEach-Object {
      if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Host ("  " + [string]$_.Exception.Message) }
      else { Write-Host ("  " + [string]$_) }
    }
    $code = $LASTEXITCODE
  } finally {
    if ($pushed) { Pop-Location }
    $ErrorActionPreference = $prev
  }
  return $code
}

function Read-DotEnvValue([string]$Path, [string]$Key, [string]$Default = '') {
  if (-not (Test-Path -LiteralPath $Path)) { return $Default }
  foreach ($line in [System.IO.File]::ReadAllLines($Path)) {
    $m = [regex]::Match($line, '^\s*' + [regex]::Escape($Key) + '\s*=\s*(.*?)\s*$')
    if ($m.Success) {
      $v = $m.Groups[1].Value.Trim()
      if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) { $v = $v.Substring(1, $v.Length - 2) }
      return $v
    }
  }
  return $Default
}

function Get-BridgeHealth([int]$Port, [int]$TimeoutMs = 2500) {
  try {
    $sec = [Math]::Max(1, [int][Math]::Ceiling($TimeoutMs / 1000.0))
    $resp = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/healthz" -f $Port) -UseBasicParsing -TimeoutSec $sec
    if ($resp.StatusCode -ne 200) { return $null }
    $json = $resp.Content | ConvertFrom-Json
    if ($json -and $json.service -eq 'tg-bridge') { return $json }
  } catch {}
  return $null
}

function Test-ForbiddenName([string]$Name) {
  if ($Name -eq '.env.example') { return $false }
  if ($Name -eq '.env' -or $Name -like '.env.*' -or $Name -like '.env-*') { return $true }
  if ($Name -eq 'backups' -or $Name -eq 'bridge.log' -or $Name -eq 'state.json' -or $Name -eq 'tg-bridge.pid' -or $Name -eq '.autostart.lock') { return $true }
  if ($Name -like '*.log') { return $true }
  return $false
}

# Копирует каталог для резервной копии без node_modules, backups, .env, логов, state и PID-файлов.
function Copy-FilteredTree([string]$SourceDir, [string]$DestDir) {
  if (-not (Test-Path -LiteralPath $SourceDir)) { return }
  New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
  $forbiddenDirs = @('node_modules', 'backups', '.git')
  foreach ($item in @(Get-ChildItem -LiteralPath $SourceDir -Force -ErrorAction SilentlyContinue)) {
    $name = $item.Name
    if (Test-ForbiddenName $name) { continue }
    if ($item.PSIsContainer) {
      if ($forbiddenDirs -contains $name) { continue }
      Copy-FilteredTree $item.FullName (Join-Path $DestDir $name)
    } else {
      Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $DestDir $name) -Force
    }
  }
}

# ---------------------------------------------------------------------------
# Проверки окружения
# ---------------------------------------------------------------------------
if (-not (Test-Path -LiteralPath (Join-Path $BridgeDir 'src\index.js'))) { throw ('Не найден tg-bridge: ' + $BridgeDir) }
if (-not (Test-Path -LiteralPath (Join-Path $InstallerDir 'Build-Portable.ps1'))) { throw ('Не найден установщик: ' + $InstallerDir) }
if (-not (Test-Path -LiteralPath $PluginPath)) { throw ('Не найден плагин автозапуска: ' + $PluginPath) }
$node = Find-Node
if (-not $node) { throw 'Node.js не найден в PATH — нужен для сборки и тестов.' }

Write-Host ("OpenCode TG Bridge - полная пересборка ({0})" -f $Stamp) -ForegroundColor White
Write-Info ("tg-bridge: {0}" -f $BridgeDir)
Write-Info ("установщик: {0}" -f $InstallerDir)
Write-Info ("node: {0}" -f $node)

# ---------------------------------------------------------------------------
# 0. Резервная копия с меткой времени
# ---------------------------------------------------------------------------
if (-not $NoBackup) {
  Write-Step '0/5 Резервная копия перед пересборкой (папка с меткой времени)'
  $backupsRoot = Join-Path $BridgeDir 'backups'
  $backupDir = Join-Path $backupsRoot ("rebuild-{0}" -f $Stamp)
  New-Item -ItemType Directory -Force -Path $backupDir | Out-Null

  # Исходники tg-bridge (без node_modules, .env, backups, логов)
  Copy-FilteredTree $BridgeDir (Join-Path $backupDir 'tg-bridge')

  # Текущий payload установщика (runtime-файлы без node_modules) и плагин автозапуска
  if (Test-Path -LiteralPath (Join-Path $PayloadDir 'tg-bridge')) {
    Copy-FilteredTree (Join-Path $PayloadDir 'tg-bridge') (Join-Path $backupDir 'payload\tg-bridge')
  }
  $payloadPlugin = Join-Path $PayloadDir 'plugins\tg-autostart.ts'
  if (Test-Path -LiteralPath $payloadPlugin) {
    $backupPluginDir = Join-Path $backupDir 'payload\plugins'
    New-Item -ItemType Directory -Force -Path $backupPluginDir | Out-Null
    Copy-Item -LiteralPath $payloadPlugin -Destination (Join-Path $backupPluginDir 'tg-autostart.ts') -Force
  }

  # Предыдущие ZIP и единый установщик дистрибутива (если уже собраны)
  $distDir = Join-Path $InstallerDir 'dist'
  $oldZip = $null
  $oldInstallerExe = $null
  if (Test-Path -LiteralPath $distDir) {
    $oldZip = Get-ChildItem -LiteralPath $distDir -File -Filter 'OpenCode-TG-Bridge-Setup-v*.zip' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $oldInstallerExe = Get-ChildItem -LiteralPath $distDir -File -Filter 'OpenCode-TG-Bridge-Installer-v*.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  }
  if ($oldZip -or $oldInstallerExe) {
    $backupDistDir = Join-Path $backupDir 'dist'
    New-Item -ItemType Directory -Force -Path $backupDistDir | Out-Null
    if ($oldZip) { Copy-Item -LiteralPath $oldZip.FullName -Destination (Join-Path $backupDistDir $oldZip.Name) -Force }
    if ($oldInstallerExe) { Copy-Item -LiteralPath $oldInstallerExe.FullName -Destination (Join-Path $backupDistDir $oldInstallerExe.Name) -Force }
  }

  $manifest = [ordered]@{
    createdAt = (Get-Date).ToString('o')
    stamp = $Stamp
    bridgeDir = $BridgeDir
    installerDir = $InstallerDir
    plugin = $PluginPath
    previousDistZip = if ($oldZip) { $oldZip.Name } else { $null }
    previousInstallerExe = if ($oldInstallerExe) { $oldInstallerExe.Name } else { $null }
  }
  $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $backupDir 'manifest.json') -Encoding UTF8

  # Ротация: оставляем последние $KeepBackups резервных копий rebuild-*
  if ($KeepBackups -gt 0 -and (Test-Path -LiteralPath $backupsRoot)) {
    $oldBackups = @(Get-ChildItem -LiteralPath $backupsRoot -Directory -Filter 'rebuild-*' | Sort-Object Name -Descending | Select-Object -Skip $KeepBackups)
    foreach ($ob in $oldBackups) { Remove-Item -LiteralPath $ob.FullName -Recurse -Force -ErrorAction SilentlyContinue }
  }
  Write-Ok ("резервная копия: {0}" -f $backupDir)
} else {
  Write-Info 'резервная копия пропущена (-NoBackup)'
}

# ---------------------------------------------------------------------------
# 1. Бандлы редактора (esbuild) — если менялись исходники
# ---------------------------------------------------------------------------
Write-Step '1/5 Сборка браузерных бандлов (esbuild)'
if ($SkipWebBuild) {
  Write-Info 'сборка бандлов пропущена (-SkipWebBuild)'
} else {
  $webDir = Join-Path $BridgeDir 'web'
  $vendorDir = Join-Path $BridgeDir 'public\vendor'
  $needWebBuild = [bool]$ForceWebBuild
  if (-not $needWebBuild) {
    $sources = @()
    if (Test-Path -LiteralPath $webDir) { $sources += @(Get-ChildItem -LiteralPath $webDir -Recurse -File) }
    foreach ($extra in @('scripts\build-web.mjs', 'package.json', 'package-lock.json')) {
      $p = Join-Path $BridgeDir $extra
      if (Test-Path -LiteralPath $p) { $sources += (Get-Item -LiteralPath $p) }
    }
    foreach ($outName in @('editor.js', 'highlight.js')) {
      $out = Join-Path $vendorDir $outName
      if (-not (Test-Path -LiteralPath $out)) { $needWebBuild = $true; break }
      $outTime = (Get-Item -LiteralPath $out).LastWriteTimeUtc
      foreach ($src in $sources) {
        if ($src.LastWriteTimeUtc -gt $outTime) { $needWebBuild = $true; break }
      }
      if ($needWebBuild) { break }
    }
  }
  if ($needWebBuild) {
    $buildCode = Invoke-Native $node @((Join-Path $BridgeDir 'scripts\build-web.mjs')) $BridgeDir
    if ($buildCode -ne 0) { throw ('build-web.mjs завершился с ошибкой (код ' + $buildCode + ')') }
    Write-Ok 'бандлы public/vendor/editor.js и highlight.js пересобраны'
  } else {
    Write-Ok 'исходники web/ не менялись — бандлы актуальны (пропуск; -ForceWebBuild — принудительно)'
  }
}

# ---------------------------------------------------------------------------
# 2. Синхронизация payload установщика
# ---------------------------------------------------------------------------
Write-Step '2/5 Синхронизация payload установщика (tg-bridge + плагин автозапуска)'
$payloadArgs = @((Join-Path $InstallerDir 'tools\build-payload.mjs'))
if ($SkipPayloadDeps) { $payloadArgs += '--no-deps' }
$payloadCode = Invoke-Native $node $payloadArgs $InstallerDir
if ($payloadCode -ne 0) { throw ('build-payload.mjs завершился с ошибкой (код ' + $payloadCode + ')') }
# Дополнительная страховка: личные файлы не должны присутствовать в payload
foreach ($bad in @('.env', 'backups', 'bridge.log', 'state.json', 'tg-bridge.pid', '.autostart.lock')) {
  $badPath = Join-Path (Join-Path $PayloadDir 'tg-bridge') $bad
  if (Test-Path -LiteralPath $badPath) {
    Remove-Item -LiteralPath $badPath -Recurse -Force -ErrorAction SilentlyContinue
    Write-Warn ('удалён личный файл из payload: ' + $bad)
  }
}
Write-Ok 'payload синхронизирован (без .env, backups/ и bridge.log)'

# ---------------------------------------------------------------------------
# 3. Сборка дистрибутива (портативная папка + ZIP + единый установщик Inno Setup)
# ---------------------------------------------------------------------------
Write-Step '3/5 Сборка дистрибутива (portable + ZIP + OpenCode-TG-Bridge-Installer + проверка чистоты)'
& (Join-Path $InstallerDir 'Build-Portable.ps1') -SkipPayload
$pkgDir = Join-Path $InstallerDir 'dist\OpenCode-TG-Bridge-Setup'
$zipFile = Get-ChildItem -LiteralPath (Join-Path $InstallerDir 'dist') -File -Filter 'OpenCode-TG-Bridge-Setup-v*.zip' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $zipFile) { throw 'После сборки не найден ZIP-архив дистрибутива' }
$installerExe = Get-ChildItem -LiteralPath (Join-Path $InstallerDir 'dist') -File -Filter 'OpenCode-TG-Bridge-Installer-v*.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installerExe) { throw 'После сборки не найден единый установщик OpenCode-TG-Bridge-Installer-v*.exe' }
if ($installerExe.Length -lt 1MB) { throw ('Единый установщик подозрительно мал: ' + $installerExe.FullName) }
foreach ($rel in @('tg-bridge\src\webapp.js', 'tg-bridge\public\app.js', 'tg-bridge\public\app.css', 'tg-bridge\public\index.html', 'tg-bridge\public\sw.js', 'tg-bridge\public\vendor\editor.js', 'tg-bridge\public\vendor\highlight.js', 'plugins\tg-autostart.ts')) {
  $candidate = Join-Path (Join-Path $pkgDir 'payload') $rel
  if (-not (Test-Path -LiteralPath $candidate)) { throw ('В дистрибутиве отсутствует файл: ' + $rel) }
}
if (-not (Test-Path -LiteralPath (Join-Path $pkgDir 'launcher\uninstall-cleanup.ps1'))) {
  throw 'В дистрибутиве отсутствует launcher\uninstall-cleanup.ps1'
}
Write-Ok ("дистрибутив: {0}" -f $pkgDir)
Write-Ok ("архив: {0} ({1:N2} МБ)" -f $zipFile.FullName, ($zipFile.Length / 1MB))
Write-Ok ("установщик: {0} ({1:N2} МБ)" -f $installerExe.FullName, ($installerExe.Length / 1MB))

# ---------------------------------------------------------------------------
# 4. Тесты
# ---------------------------------------------------------------------------
if ($SkipTests) {
  Write-Step '4/5 Тесты (пропущены: -SkipTests)'
} else {
  Write-Step '4/5 Тесты'
  foreach ($t in @('test\run-tests.js', 'test\tunnel-tests.js', 'test\bot-tests.js')) {
    Write-Info ("запуск {0}" -f $t)
    $testCode = Invoke-Native $node @((Join-Path $BridgeDir $t)) $BridgeDir
    if ($testCode -ne 0) { throw ($t + ' завершился с ошибкой (код ' + $testCode + ')') }
  }
  $installerTest = Join-Path $InstallerDir 'test\installer-tests.mjs'
  if (Test-Path -LiteralPath $installerTest) {
    Write-Info 'запуск installer\test\installer-tests.mjs (изолированные LOCALAPPDATA, ярлыки и тестовая ветка реестра)'
    $testCode = Invoke-Native $node @($installerTest) $InstallerDir
    if ($testCode -ne 0) { throw ('installer\test\installer-tests.mjs завершился с ошибкой (код ' + $testCode + ')') }
  }
  if ($WithUiTests) {
    Write-Info 'запуск test\ui-tests.mjs (реальный OpenCode + headless Chrome)'
    $testCode = Invoke-Native $node @((Join-Path $BridgeDir 'test\ui-tests.mjs')) $BridgeDir
    if ($testCode -ne 0) { throw ('test\ui-tests.mjs завершился с ошибкой (код ' + $testCode + ')') }
  } else {
    Write-Info 'UI-тесты пропущены (запустите с -WithUiTests)'
  }
  Write-Ok 'тесты пройдены'
}

# ---------------------------------------------------------------------------
# 5. Мягкий перезапуск живого моста
# ---------------------------------------------------------------------------
if ($NoRestart) {
  Write-Step '5/5 Перезапуск живого моста (пропущен: -NoRestart)'
} else {
  Write-Step '5/5 Мягкий перезапуск живого моста'
  $envPath = Join-Path $BridgeDir '.env'
  $port = 4097
  $portRaw = Read-DotEnvValue $envPath 'WEBAPP_PORT' '4097'
  $parsedPort = 0
  if ([int]::TryParse($portRaw, [ref]$parsedPort) -and $parsedPort -gt 0 -and $parsedPort -lt 65536) { $port = $parsedPort }
  $accessKey = Read-DotEnvValue $envPath 'WEBAPP_ACCESS_KEY' ''
  $entry = Join-Path $BridgeDir 'src\index.js'
  $health = Get-BridgeHealth $port 2500
  $oldPid = $null

  if ($health) {
    $oldPid = [int]$health.pid
    Write-Info ("мост запущен: PID {0}, порт {1}" -f $oldPid, $port)
    $restarted = $false
    try {
      $headers = @{ 'Content-Type' = 'application/json' }
      if ($accessKey) { $headers['X-Access-Key'] = $accessKey }
      $null = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/bridge/restart" -f $port) -Method Post -Headers $headers -Body '{}' -UseBasicParsing -TimeoutSec 5
      $restarted = $true
      Write-Info 'отправлена команда мягкого перезапуска (/api/bridge/restart)'
    } catch {
      Write-Warn ("не удалось вызвать /api/bridge/restart: " + $_.Exception.Message)
    }
    if (-not $restarted) {
      Write-Warn 'фолбэк: останавливаю старый процесс и запускаю новый экземпляр вручную…'
      try { Stop-Process -Id $oldPid -Force -ErrorAction Stop } catch {}
      $waitOld = (Get-Date).AddSeconds(8)
      while ((Get-Date) -lt $waitOld) {
        if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 200
      }
      Start-Sleep -Milliseconds 400
      $pidFile = Join-Path $BridgeDir 'tg-bridge.pid'
      if (Test-Path -LiteralPath $pidFile) {
        try {
          $pidJson = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
          if ([int]$pidJson.pid -eq $oldPid) { Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue }
        } catch {}
      }
      Start-Process -FilePath $node -ArgumentList @($entry) -WorkingDirectory $BridgeDir -WindowStyle Hidden | Out-Null
    }
    $deadline = (Get-Date).AddSeconds(40)
    $newHealth = $null
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Milliseconds 350
      $h = Get-BridgeHealth $port 1500
      if ($h -and [int]$h.pid -ne $oldPid) { $newHealth = $h; break }
    }
    if (-not $newHealth) {
      throw ("Мост не перезапустился за 40 с (старый PID {0}, порт {1}). Проверьте bridge.log." -f $oldPid, $port)
    }
    Write-Ok ("живой мост перезапущен: PID {0} -> {1}, порт {2}; SSE-клиенты переподключатся автоматически" -f $oldPid, [int]$newHealth.pid, $port)
  } else {
    Write-Info ("мост на порту {0} не запущен — запускаю новый экземпляр" -f $port)
    Start-Process -FilePath $node -ArgumentList @($entry) -WorkingDirectory $BridgeDir -WindowStyle Hidden | Out-Null
    $deadline = (Get-Date).AddSeconds(25)
    $newHealth = $null
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Milliseconds 350
      $h = Get-BridgeHealth $port 1500
      if ($h) { $newHealth = $h; break }
    }
    if (-not $newHealth) { throw ("Мост не запустился за 25 с (порт {0}). Проверьте bridge.log." -f $port) }
    Write-Ok ("мост запущен: PID {0}, порт {1}" -f [int]$newHealth.pid, $port)
  }
}

$Stopwatch.Stop()
Write-Host ''
Write-Ok ("Готово за {0:N1} с. Живой мост и дистрибутив установщика актуальны." -f $Stopwatch.Elapsed.TotalSeconds)
if ($backupDir) { Write-Info ("резервная копия: {0}" -f $backupDir) }
if ($zipFile) { Write-Info ("ZIP: {0}" -f $zipFile.FullName) }
if ($installerExe) { Write-Info ("Установщик: {0}" -f $installerExe.FullName) }
exit 0
