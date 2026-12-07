# Black Forest Desk — Chrome / Edge (Windows)
# Downloads the Chromium MV3 zip, unpacks to a permanent folder, opens the
# extensions page. Load unpacked once (Developer mode) — Chrome/Edge cannot
# silent-install from a zip until Chrome Web Store / Edge Add-ons is live.
#
# Preferred Downloads one-click:
#   powershell -ExecutionPolicy Bypass -File install-desk-chromium.ps1
# Or from the release URL:
#   irm https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension/install-desk-chromium.ps1 | iex
#
# Env overrides:
#   DESK_CHROMIUM_ZIP_URL  — zip URL (default: stable desk-extension asset)
#   DESK_INSTALL_DIR       — unpack folder (default: %LOCALAPPDATA%\BlackForest\Desk-chromium)

[CmdletBinding()]
param(
  [string]$ZipUrl = $env:DESK_CHROMIUM_ZIP_URL,
  [string]$InstallDir = $env:DESK_INSTALL_DIR,
  [switch]$SkipBrowser
)

$ErrorActionPreference = "Stop"

if (-not $ZipUrl) {
  $ZipUrl = "https://github.com/BlackForestPorsche/label-connect/releases/download/desk-extension/Black.Forest.Desk-chromium.zip"
}
if (-not $InstallDir) {
  $InstallDir = Join-Path $env:LOCALAPPDATA "BlackForest\Desk-chromium"
}

$staging = Join-Path $env:TEMP ("BlackForestDesk-chromium-" + [guid]::NewGuid().ToString("n"))
$zipPath = Join-Path $staging "Black.Forest.Desk-chromium.zip"

Write-Host "Black Forest Desk (Chrome / Edge)"
Write-Host "  Zip:  $ZipUrl"
Write-Host "  Dest: $InstallDir"

New-Item -ItemType Directory -Force -Path $staging | Out-Null
try {
  Write-Host "Downloading…"
  Invoke-WebRequest -Uri $ZipUrl -OutFile $zipPath -UseBasicParsing

  if (Test-Path $InstallDir) {
    Write-Host "Replacing existing folder…"
    Remove-Item -Recurse -Force $InstallDir
  }
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

  Write-Host "Unpacking…"
  Expand-Archive -LiteralPath $zipPath -DestinationPath $InstallDir -Force

  # Some zips nest a single top folder; flatten so manifest.json is at InstallDir root.
  $manifest = Join-Path $InstallDir "manifest.json"
  if (-not (Test-Path $manifest)) {
    $nested = Get-ChildItem -Path $InstallDir -Directory | Select-Object -First 1
    if ($nested -and (Test-Path (Join-Path $nested.FullName "manifest.json"))) {
      Get-ChildItem -Path $nested.FullName -Force | ForEach-Object {
        Move-Item -LiteralPath $_.FullName -Destination $InstallDir -Force
      }
      Remove-Item -Recurse -Force $nested.FullName
    }
  }

  if (-not (Test-Path (Join-Path $InstallDir "manifest.json"))) {
    throw "manifest.json missing after unpack — zip layout unexpected."
  }

  try {
    Set-Clipboard -Value $InstallDir
    Write-Host "Install folder copied to clipboard."
  } catch {
    Write-Host "Clipboard unavailable; copy this path manually:"
  }

  Write-Host ""
  Write-Host "Next (once per browser):"
  Write-Host "  1. Open chrome://extensions  and/or  edge://extensions"
  Write-Host "  2. Turn on Developer mode"
  Write-Host "  3. Load unpacked → paste:"
  Write-Host "     $InstallDir"
  Write-Host "  4. Pin Black Forest Desk"
  Write-Host ""
  Write-Host "Updates: Desk popup → Download update → unzip over the same folder → Reload Desk."
  Write-Host "Same package as Firefox Desk: Create R/O print, SSF On-the-Lot, shop gate sync."

  if (-not $SkipBrowser) {
    $chrome = @(
      "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe",
      "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
      "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    $edge = @(
      "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
      "${env:ProgramFiles}\Microsoft\Edge\Application\msedge.exe",
      "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1

    if ($chrome) {
      Start-Process -FilePath $chrome -ArgumentList "chrome://extensions"
    }
    if ($edge) {
      Start-Process -FilePath $edge -ArgumentList "edge://extensions"
    }
    if (-not $chrome -and -not $edge) {
      Write-Host "Chrome/Edge not found on PATH — open chrome://extensions or edge://extensions yourself."
    }
  }

  Write-Host "Done."
  exit 0
}
finally {
  if (Test-Path $staging) {
    Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
  }
}
