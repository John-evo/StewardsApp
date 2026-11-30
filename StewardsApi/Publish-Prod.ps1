# Publish-Prod.ps1 - StewardsApi
# Run from: C:\Users\johnl\StewardsApp\StewardsApi
# Creates ..\StewardsApi-Prod-YYYYMMDD-HHMMSS.zip

param(
    [string]$OutputDir = "..\publish-prod",
    # Accepted for the same command line as the other apps; this script never commits or pushes.
    [switch]$SkipGit
)

$ErrorActionPreference = "Stop"

# Zip a folder with forward-slash entry names. Compress-Archive in Windows PowerShell 5 writes backslashes
# (training\Showing_Help.html), and the app's OTA updater (@capgo/capacitor-updater) rejects any bundle with a
# backslash path, so the phones silently stay on the old version. Fails the build if a backslash gets in.
function New-ForwardSlashZip([string]$SourceDir, [string]$ZipPath, [string[]]$ExcludeTopLevel = @()) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $src = (Resolve-Path $SourceDir).Path.TrimEnd('\', '/')
    if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
    $zip = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        Get-ChildItem -Path $src -Recurse -File | ForEach-Object {
            $rel = $_.FullName.Substring($src.Length + 1).Replace('\', '/')
            $top = $rel.Split('/')[0]
            if ($ExcludeTopLevel -contains $top) { return }
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally { $zip.Dispose() }
    $check = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        $bad = @($check.Entries | Where-Object { $_.FullName.Contains('\') })
        if ($bad.Count -gt 0) { throw "Zip $ZipPath has backslash paths, e.g. $($bad[0].FullName)" }
    } finally { $check.Dispose() }
}

Write-Host "=== 1. Syncing PWA static files to wwwroot (if parent copies exist) ===" -ForegroundColor Cyan
$syncBat = Join-Path $PSScriptRoot "Sync-StaticFiles.bat"
& cmd /c "`"$syncBat`" < nul"

Write-Host "=== 2. Cleaning previous publish output ===" -ForegroundColor Cyan
if (Test-Path $OutputDir) {
    Remove-Item $OutputDir -Recurse -Force
}

Write-Host "=== 3. Restoring for win-x64 ===" -ForegroundColor Cyan
dotnet restore ".\StewardsApi.csproj" -r win-x64
if ($LASTEXITCODE -ne 0) { Write-Error "dotnet restore failed"; exit 1 }

Write-Host "=== 4. Publishing StewardsApi (Release, win-x64) ===" -ForegroundColor Cyan
dotnet publish ".\StewardsApi.csproj" `
    -c Release `
    -o $OutputDir `
    --no-restore `
    -r win-x64 `
    --self-contained false
if ($LASTEXITCODE -ne 0) { Write-Error "dotnet publish failed"; exit 1 }

Write-Host "=== 4c. Building OTA bundle for the native app ===" -ForegroundColor Cyan
$verJsonPath = Join-Path $OutputDir "wwwroot\version.json"
if (Test-Path $verJsonPath) {
    $ver = (Get-Content $verJsonPath -Raw | ConvertFrom-Json).version
    $otaDir = Join-Path $OutputDir "wwwroot\ota"
    New-Item -ItemType Directory -Force -Path $otaDir | Out-Null
    $otaZip = Join-Path $otaDir "stewards-$ver.zip"
    # Everything the app bundles (an OTA bundle replaces the whole bundle, so nothing may be left out). ota is the output folder.
    New-ForwardSlashZip -SourceDir (Join-Path $OutputDir "wwwroot") -ZipPath $otaZip -ExcludeTopLevel @("ota")
    Write-Host "  OTA bundle: wwwroot\ota\stewards-$ver.zip" -ForegroundColor DarkGray
} else {
    Write-Host "  wwwroot\version.json not found in publish output - skipping OTA bundle." -ForegroundColor DarkYellow
}

Write-Host "=== 5. Stripping appsettings*.json (except the template) and web.config from publish output ===" -ForegroundColor Cyan
Get-ChildItem -Path $OutputDir -Filter "appsettings*.json" -File | Where-Object { $_.Name -ne "appsettings.template.json" } | ForEach-Object {
    Write-Host "  Removing $($_.Name) from publish output (never ship config/secrets in the deploy zip)"
    Remove-Item $_.FullName -Force
}
$wc = Join-Path $OutputDir "web.config"
if (Test-Path $wc) {
    # Shipped as web.config.template (first install only: rename it to web.config). Never as web.config, so a deploy
    # cannot overwrite the server's own copy.
    Write-Host "  Renaming web.config to web.config.template (the server keeps its own web.config)" -ForegroundColor DarkYellow
    Move-Item $wc (Join-Path $OutputDir "web.config.template") -Force
}

Write-Host "=== 6. Creating deployment zip ===" -ForegroundColor Cyan
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$zipPath = Join-Path ".." "StewardsApi-Prod-$timestamp.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
New-ForwardSlashZip -SourceDir $OutputDir -ZipPath $zipPath

Write-Host ""
Write-Host "Published to: $OutputDir" -ForegroundColor Green
Write-Host "Zip: $zipPath" -ForegroundColor Green
Write-Host "NOTE: appsettings.json and web.config are NOT in this zip (only the .template copies, for a first install). Keep the server copies." -ForegroundColor Yellow
Write-Host "Deploy under IIS e.g. /stewardsapp -> open /stewardsapp/StewardsApp.html"

