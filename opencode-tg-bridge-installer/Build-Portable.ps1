# Сборка дистрибутива OpenCode TG Bridge: портативная папка, ZIP и единый установщик Inno Setup.
# Использование: powershell -ExecutionPolicy Bypass -File .\Build-Portable.ps1 [-SkipPayload] [-KeepDistBackups 12]
[CmdletBinding()]
param(
  [switch]$SkipPayload,
  [int]$KeepDistBackups = 12
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Version = '1.0.0'
$DistRoot = Join-Path $Root 'dist'
$PkgName = 'OpenCode-TG-Bridge-Setup'
$PkgDir = Join-Path $DistRoot $PkgName
$ZipPath = Join-Path $DistRoot ("{0}-v{1}.zip" -f $PkgName, $Version)
$InstallerExeName = "OpenCode-TG-Bridge-Installer-v$Version.exe"
$InstallerExePath = Join-Path $DistRoot $InstallerExeName
$IssPath = Join-Path $Root 'installer.iss'
$DistBackupsDir = Join-Path $DistRoot 'backups'

function Write-Step([string]$Text) { Write-Host ("==> " + $Text) -ForegroundColor Cyan }

function Find-Iscc {
  try {
    $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) { return $cmd.Source }
  } catch {}
  $candidates = @()
  if ($env:LOCALAPPDATA) {
    $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 7\ISCC.exe')
    $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
  }
  if ($env:ProgramFiles) {
    $candidates += (Join-Path $env:ProgramFiles 'Inno Setup 7\ISCC.exe')
    $candidates += (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe')
  }
  if (${env:ProgramFiles(x86)}) {
    $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 7\ISCC.exe')
    $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe')
  }
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  try {
    $found = Get-ChildItem -LiteralPath $env:LOCALAPPDATA -Filter 'ISCC.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.FullName }
  } catch {}
  return $null
}

function Find-Winget {
  try {
    $cmd = Get-Command winget.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
  } catch {}
  if ($env:LOCALAPPDATA) {
    $alias = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\winget.exe'
    if (Test-Path -LiteralPath $alias) { return $alias }
  }
  return $null
}

# Удаляет из каталога payload личные/служебные файлы (.env, backups/, bridge.log, state.json, PID-файлы).
# Проходит только по runtime-каталогам, не заходя в node_modules (там только production-пакеты).
function Remove-ForbiddenFromDir([string]$RootDir) {
  $removed = @()
  if (-not (Test-Path -LiteralPath $RootDir)) { return $removed }
  $queue = New-Object System.Collections.Generic.Queue[string]
  $queue.Enqueue((Resolve-Path -LiteralPath $RootDir).Path)
  while ($queue.Count -gt 0) {
    $dir = $queue.Dequeue()
    foreach ($item in @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)) {
      $name = $item.Name
      $isForbidden = $false
      if ($name -eq '.env.example') { $isForbidden = $false }
      elseif ($name -eq '.env' -or $name -like '.env.*' -or $name -like '.env-*') { $isForbidden = $true }
      elseif ($name -eq 'backups' -or $name -eq 'bridge.log' -or $name -eq 'state.json' -or $name -eq 'tg-bridge.pid' -or $name -eq '.autostart.lock') { $isForbidden = $true }
      elseif ($name -like '*.log') { $isForbidden = $true }
      if ($isForbidden) {
        Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction SilentlyContinue
        $removed += $item.FullName
        continue
      }
      if ($item.PSIsContainer -and $name -ne 'node_modules') { $queue.Enqueue($item.FullName) }
    }
  }
  return $removed
}

function Assert-ArchiveClean([string]$ArchivePath) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($ArchivePath)
  $badEntries = @()
  try {
    foreach ($entry in $zip.Entries) {
      $full = ($entry.FullName -replace '\\', '/')
      if ($full -match '(^|/)node_modules/') { continue }
      $leaf = ($full -split '/')[-1]
      if (($leaf -eq '.env' -or $leaf -like '.env.*' -or $leaf -like '.env-*') -and $leaf -ne '.env.example') { $badEntries += $full }
      if ($full -match '(^|/)backups(/|$)') { $badEntries += $full }
      if ($leaf -eq 'bridge.log' -or $leaf -eq 'state.json' -or $leaf -eq 'tg-bridge.pid' -or $leaf -like '*.log' -or $leaf -eq '.autostart.lock') { $badEntries += $full }
    }
  } finally {
    $zip.Dispose()
  }
  if ($badEntries.Count -gt 0) {
    $uniq = @($badEntries | Select-Object -Unique)
    throw ('В дистрибутив попали запрещённые файлы: ' + ($uniq -join ', '))
  }
}

function Backup-PreviousDistArtifacts {
  $old = @()
  if (Test-Path -LiteralPath $DistRoot) {
    $old += @(Get-ChildItem -LiteralPath $DistRoot -File -Filter 'OpenCode-TG-Bridge-Setup-v*.zip' -ErrorAction SilentlyContinue)
    $old += @(Get-ChildItem -LiteralPath $DistRoot -File -Filter 'OpenCode-TG-Bridge-Installer-v*.exe' -ErrorAction SilentlyContinue)
  }
  if ($old.Count -eq 0) { return $null }
  $stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'
  $backupDir = Join-Path $DistBackupsDir $stamp
  $suffix = 1
  while (Test-Path -LiteralPath $backupDir) {
    $backupDir = Join-Path $DistBackupsDir ("{0}-{1}" -f $stamp, $suffix)
    $suffix++
  }
  New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
  foreach ($a in $old) {
    Copy-Item -LiteralPath $a.FullName -Destination (Join-Path $backupDir $a.Name) -Force
  }
  Write-Host ("  ✔ предыдущая сборка сохранена в dist\backups: " + (Split-Path -Leaf $backupDir)) -ForegroundColor Green
  if ($KeepDistBackups -gt 0 -and (Test-Path -LiteralPath $DistBackupsDir)) {
    $oldDirs = @(Get-ChildItem -LiteralPath $DistBackupsDir -Directory | Sort-Object Name -Descending | Select-Object -Skip $KeepDistBackups)
    foreach ($d in $oldDirs) { Remove-Item -LiteralPath $d.FullName -Recurse -Force -ErrorAction SilentlyContinue }
  }
  return $backupDir
}

$node = $null
try {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $node = $cmd.Source }
} catch {}
if (-not $node) {
  foreach ($c in @((Join-Path $env:ProgramFiles 'nodejs\node.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'))) {
    if ($c -and (Test-Path -LiteralPath $c)) { $node = $c; break }
  }
}

Write-Step '1/6 Подготовка payload (runtime tg-bridge + production-зависимости)'
$payloadTg = Join-Path $Root 'payload\tg-bridge'
if (-not $SkipPayload) {
  if (-not $node) { throw 'Node.js не найден — нужен для сборки payload. Установите Node.js LTS.' }
  & $node (Join-Path $Root 'tools\build-payload.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'build-payload.mjs завершился с ошибкой' }
} elseif (-not (Test-Path -LiteralPath (Join-Path $payloadTg 'src\index.js'))) {
  throw 'payload/tg-bridge не найден. Запустите сборку без -SkipPayload.'
}
$removedForbidden = @(Remove-ForbiddenFromDir (Join-Path $Root 'payload'))
if ($removedForbidden.Count -gt 0) {
  Write-Host ('  удалены личные файлы из payload: ' + (($removedForbidden | ForEach-Object { Split-Path -Leaf $_ }) -join ', ')) -ForegroundColor Yellow
}
if (Test-Path -LiteralPath (Join-Path $payloadTg '.env')) { throw 'КРИТИЧНО: в payload/tg-bridge обнаружен личный .env' }
Write-Host '  ✔ payload проверен: .env, backups/ и bridge.log отсутствуют' -ForegroundColor Green

Write-Step '2/6 Генерация иконки лаунчера и графики установщика'
if ($node) {
  & $node (Join-Path $Root 'tools\make-ico.mjs')
} else {
  Write-Host '  node не найден — пропускаем генерацию app.ico' -ForegroundColor Yellow
}
$artScript = Join-Path $Root 'tools\make-installer-art.ps1'
if (Test-Path -LiteralPath $artScript) {
  & $artScript
} else {
  Write-Host '  tools\make-installer-art.ps1 не найден — используется стандартная графика Inno Setup' -ForegroundColor Yellow
}

Write-Step '3/6 Компиляция быстрого лаунчера (OpenCode-TG-Bridge-Setup.exe)'
$cscCandidates = @(
  (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
  (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
)
$csc = $cscCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
$exeRoot = Join-Path $Root 'OpenCode-TG-Bridge-Setup.exe'
if ($csc) {
  $cscDir = Split-Path -Parent $csc
  $refs = @()
  foreach ($asm in @('System.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll')) {
    $candidate = Join-Path $cscDir $asm
    if (Test-Path -LiteralPath $candidate) { $refs += ('/r:' + $candidate) } else { $refs += ('/r:' + $asm) }
  }
  $cscArgs = @('/nologo', '/target:winexe', '/optimize+', '/codepage:65001')
  $ico = Join-Path $Root 'launcher\app.ico'
  if (Test-Path -LiteralPath $ico) { $cscArgs += ('/win32icon:' + $ico) }
  $cscArgs += ('/out:' + $exeRoot)
  $cscArgs += $refs
  $cscArgs += (Join-Path $Root 'launcher\OpenCodeTGSetup.cs')
  & $csc @cscArgs
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exeRoot)) { throw 'Не удалось скомпилировать OpenCode-TG-Bridge-Setup.exe' }
  Write-Host "  ✔ $exeRoot"
} else {
  Write-Host '  csc.exe не найден — пропускаем компиляцию .exe (Start-Installer.bat продолжит работать).' -ForegroundColor Yellow
}

Write-Step '4/6 Сборка портативной папки dist'
if (Test-Path -LiteralPath $PkgDir) { Remove-Item -LiteralPath $PkgDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $PkgDir | Out-Null
Copy-Item -LiteralPath (Join-Path $Root 'Start-Installer.bat') -Destination $PkgDir
Copy-Item -LiteralPath (Join-Path $Root 'README.md') -Destination $PkgDir -ErrorAction SilentlyContinue
if (Test-Path -LiteralPath $exeRoot) { Copy-Item -LiteralPath $exeRoot -Destination $PkgDir }

$launcherDst = Join-Path $PkgDir 'launcher'
New-Item -ItemType Directory -Force -Path $launcherDst | Out-Null
foreach ($f in @('launcher.ps1', 'launch-hidden.vbs', 'OpenCodeTGSetup.cs', 'app.ico', 'uninstall-cleanup.ps1')) {
  $src = Join-Path $Root ('launcher\' + $f)
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $launcherDst }
}

$installerDst = Join-Path $PkgDir 'installer'
New-Item -ItemType Directory -Force -Path $installerDst | Out-Null
foreach ($f in @('server.js', 'package.json')) {
  Copy-Item -LiteralPath (Join-Path $Root ('installer\' + $f)) -Destination $installerDst
}
foreach ($d in @('lib', 'public', 'vendor')) {
  $src = Join-Path $Root ('installer\' + $d)
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $installerDst -Recurse -Force }
}

$payloadDst = Join-Path $PkgDir 'payload'
Copy-Item -LiteralPath (Join-Path $Root 'payload') -Destination $payloadDst -Recurse -Force
$removedPkg = @(Remove-ForbiddenFromDir $payloadDst)
if ($removedPkg.Count -gt 0) {
  Write-Host ('  удалены личные файлы из dist payload: ' + (($removedPkg | ForEach-Object { Split-Path -Leaf $_ }) -join ', ')) -ForegroundColor Yellow
}
foreach ($forbiddenPath in @((Join-Path $payloadDst 'tg-bridge\.env'), (Join-Path $payloadDst 'tg-bridge\backups'), (Join-Path $payloadDst 'tg-bridge\bridge.log'))) {
  if (Test-Path -LiteralPath $forbiddenPath) { throw ('В dist попал запрещённый путь: ' + $forbiddenPath) }
}
Write-Host '  ✔ dist payload проверен: .env, backups/ и bridge.log отсутствуют' -ForegroundColor Green

Write-Step '5/6 Сохранение предыдущих сборок, упаковка ZIP и проверка содержимого'
$distBackupDir = Backup-PreviousDistArtifacts
if (Test-Path -LiteralPath $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
Compress-Archive -Path (Join-Path $PkgDir '*') -DestinationPath $ZipPath -CompressionLevel Optimal
Assert-ArchiveClean $ZipPath
Write-Host '  ✔ ZIP проверен: .env, backups/ и bridge.log отсутствуют' -ForegroundColor Green

Write-Step '6/6 Сборка единого установщика Inno Setup (OpenCode-TG-Bridge-Installer-v1.0.0.exe)'
if (-not (Test-Path -LiteralPath $IssPath)) { throw ('Не найден скрипт установщика: ' + $IssPath) }
$iscc = Find-Iscc
if (-not $iscc) {
  Write-Host '  ISCC.exe не найден — пробуем установить Inno Setup через winget…' -ForegroundColor Yellow
  $winget = Find-Winget
  if ($winget) {
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & $winget install --id JRSoftware.InnoSetup --exact --accept-package-agreements --accept-source-agreements --silent 2>&1 | ForEach-Object {
        if ($_ -is [System.Management.Automation.ErrorRecord]) { Write-Host ('  ' + [string]$_.Exception.Message) } else { Write-Host ('  ' + [string]$_) }
      }
    } catch {
      Write-Host ('  winget: ' + $_.Exception.Message) -ForegroundColor Yellow
    } finally {
      $ErrorActionPreference = $prevPref
    }
  }
  $iscc = Find-Iscc
  if (-not $iscc) {
    throw 'ISCC.exe не найден. Установите Inno Setup: winget install --id JRSoftware.InnoSetup --exact --accept-package-agreements --accept-source-agreements'
  }
}
Write-Host ("  ISCC: {0}" -f $iscc)
if (Test-Path -LiteralPath $InstallerExePath) { Remove-Item -LiteralPath $InstallerExePath -Force }
Push-Location -LiteralPath $Root
try {
  & $iscc ("/DAppVersion=" + $Version) $IssPath
  $isccCode = $LASTEXITCODE
} finally {
  Pop-Location
}
if ($isccCode -ne 0 -or -not (Test-Path -LiteralPath $InstallerExePath)) {
  throw ('ISCC.exe завершился с ошибкой (код ' + $isccCode + ') или не создан ' + $InstallerExePath)
}
Write-Host ("  ✔ {0}" -f $InstallerExePath) -ForegroundColor Green

function Get-DirSizeMB([string]$Dir) {
  if (-not (Test-Path -LiteralPath $Dir)) { return 0 }
  $sum = (Get-ChildItem -LiteralPath $Dir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
  if (-not $sum) { return 0 }
  return [Math]::Round($sum / 1MB, 2)
}

function Get-FileSizeMB([string]$File) {
  if (-not (Test-Path -LiteralPath $File)) { return 0 }
  $len = (Get-Item -LiteralPath $File).Length
  return [Math]::Round($len / 1MB, 2)
}

Write-Host ''
Write-Host ("✔ Портативный дистрибутив готов: {0} ({1} МБ)" -f $PkgDir, (Get-DirSizeMB $PkgDir)) -ForegroundColor Green
Write-Host ("✔ ZIP-архив: {0} ({1} МБ)" -f $ZipPath, (Get-FileSizeMB $ZipPath)) -ForegroundColor Green
Write-Host ("✔ Единый установщик: {0} ({1} МБ)" -f $InstallerExePath, (Get-FileSizeMB $InstallerExePath)) -ForegroundColor Green
if ($distBackupDir) { Write-Host ("✔ Предыдущая сборка: {0}" -f $distBackupDir) -ForegroundColor DarkGray }
