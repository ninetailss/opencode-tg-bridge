# Генерация тёмных графических ассетов для Inno Setup (wizard image + small image).
# Использует иконку приложения из payload/tg-bridge/public/icons/icon-192.png.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$Root = Split-Path -Parent $PSScriptRoot
$IconCandidates = @(
  (Join-Path $Root 'payload\tg-bridge\public\icons\icon-512.png'),
  (Join-Path $Root 'payload\tg-bridge\public\icons\icon-192.png'),
  (Join-Path $Root 'payload\tg-bridge\public\icons\apple-touch-icon.png')
)
$IconPath = $IconCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $IconPath) { throw 'Не найдена иконка приложения для графики установщика (icon-192.png/icon-512.png).' }

$OutDir = Join-Path $Root 'launcher'
$LargePath = Join-Path $OutDir 'installer-wizard.png'
$SmallPath = Join-Path $OutDir 'installer-small.png'

function HexColor([string]$Hex, [int]$Alpha = 255) {
  $h = $Hex.TrimStart('#')
  $r = [Convert]::ToInt32($h.Substring(0, 2), 16)
  $g = [Convert]::ToInt32($h.Substring(2, 2), 16)
  $b = [Convert]::ToInt32($h.Substring(4, 2), 16)
  return [System.Drawing.Color]::FromArgb($Alpha, $r, $g, $b)
}

function New-Font([string]$Family, [float]$SizePx, [System.Drawing.FontStyle]$Style = [System.Drawing.FontStyle]::Regular) {
  try {
    return New-Object System.Drawing.Font($Family, $SizePx, $Style, [System.Drawing.GraphicsUnit]::Pixel)
  } catch {
    return New-Object System.Drawing.Font('Arial', $SizePx, $Style, [System.Drawing.GraphicsUnit]::Pixel)
  }
}

function Draw-CenteredText($Graphics, [string]$Text, $Font, $Brush, [float]$CenterX, [float]$Y) {
  $fmt = New-Object System.Drawing.StringFormat
  $fmt.Alignment = [System.Drawing.StringAlignment]::Center
  $fmt.LineAlignment = [System.Drawing.StringAlignment]::Near
  $rect = New-Object System.Drawing.RectangleF(0, $Y, 240, 60)
  $Graphics.DrawString($Text, $Font, $Brush, $rect, $fmt)
  $fmt.Dispose()
}

$iconImage = [System.Drawing.Image]::FromFile($IconPath)
try {
  # Большое изображение мастера: 240x459 (пропорция 164:314, тёмный строгий стиль)
  $bmp = New-Object System.Drawing.Bitmap(240, 459, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

    $bg = HexColor '#0A0A0B'
    $g.Clear($bg)

    # Тонкая акцентная линия сверху и едва заметная сетка/разделитель
    $accent = HexColor '#FAB283'
    $accentSoft = HexColor '#FAB283' 90
    $line = HexColor '#2A2A31'
    $text = HexColor '#F2F2F4'
    $muted = HexColor '#8D8D97'
    $muted2 = HexColor '#5F5F69'

    $g.FillRectangle((New-Object System.Drawing.SolidBrush($accent)), 0, 0, 240, 3)
    $g.FillRectangle((New-Object System.Drawing.SolidBrush((HexColor '#101013'))), 28, 34, 184, 391)
    $borderPen = New-Object System.Drawing.Pen($line, 1)
    $g.DrawRectangle($borderPen, 28, 34, 184, 391)

    # Иконка приложения
    $iconSize = 116
    $iconX = [int]((240 - $iconSize) / 2)
    $g.DrawImage($iconImage, $iconX, 78, $iconSize, $iconSize)

    $fTitle = New-Font 'Segoe UI' 25 ([System.Drawing.FontStyle]::Bold)
    $fAccent = New-Font 'Segoe UI' 21 ([System.Drawing.FontStyle]::Bold)
    $fSmall = New-Font 'Segoe UI' 9 ([System.Drawing.FontStyle]::Regular)
    $fTiny = New-Font 'Segoe UI' 8 ([System.Drawing.FontStyle]::Regular)
    $bText = New-Object System.Drawing.SolidBrush($text)
    $bAccent = New-Object System.Drawing.SolidBrush($accent)
    $bMuted = New-Object System.Drawing.SolidBrush($muted)
    $bMuted2 = New-Object System.Drawing.SolidBrush($muted2)

    Draw-CenteredText $g 'OpenCode' $fTitle $bText 120 220
    Draw-CenteredText $g 'TG Bridge' $fAccent $bAccent 120 252

    $sepPen = New-Object System.Drawing.Pen($line, 1)
    $g.DrawLine($sepPen, 82, 297, 158, 297)

    Draw-CenteredText $g 'SETUP & CONTROL' $fSmall $bMuted 120 315
    Draw-CenteredText $g 'Telegram · WebApp' $fTiny $bMuted 120 338
    Draw-CenteredText $g 'Windows' $fTiny $bMuted 120 353
    Draw-CenteredText $g 'v1.1.0' $fTiny $bMuted2 120 399

    $g.FillRectangle((New-Object System.Drawing.SolidBrush($accentSoft)), 82, 438, 76, 2)

    $bmp.Save($LargePath, [System.Drawing.Imaging.ImageFormat]::Png)
    $fTitle.Dispose(); $fAccent.Dispose(); $fSmall.Dispose(); $fTiny.Dispose()
    $bText.Dispose(); $bAccent.Dispose(); $bMuted.Dispose(); $bMuted2.Dispose()
    $borderPen.Dispose(); $sepPen.Dispose()
  } finally {
    $g.Dispose()
    $bmp.Dispose()
  }

  # Маленькое изображение мастера: 147x147
  $small = New-Object System.Drawing.Bitmap(147, 147, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $sg = [System.Drawing.Graphics]::FromImage($small)
  try {
    $sg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $sg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $sg.Clear((HexColor '#0A0A0B'))
    $pad = 19
    $size = 147 - ($pad * 2)
    $sg.DrawImage($iconImage, $pad, $pad, $size, $size)
    $pen = New-Object System.Drawing.Pen((HexColor '#2A2A31'), 1)
    $sg.DrawRectangle($pen, 0, 0, 146, 146)
    $pen.Dispose()
    $small.Save($SmallPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $sg.Dispose()
    $small.Dispose()
  }
} finally {
  $iconImage.Dispose()
}

Write-Host ("✔ Графика установщика создана: {0}, {1}" -f $LargePath, $SmallPath)
