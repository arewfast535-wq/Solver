<#
.SYNOPSIS
  Bumps the Android version, builds the public APK into dist/Solver.apk and
  (optionally) creates a GitHub release with the Solver.apk asset.

.DESCRIPTION
  Run manually by the owner only. The script never pushes to main, never
  deploys workers and never invents release notes: text for -Publish must be
  passed explicitly through -NotesFile.

.EXAMPLE
  .\release.ps1 -Version 2.1.1
  .\release.ps1 -Version 2.1.1 -NotesFile release-notes.txt -Publish
#>
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$NotesFile = "",
    [switch]$Publish
)

$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Version must look like 2.1.1"
}

$keystoreProps = Join-Path $PSScriptRoot "keystore.properties"
if (-not (Test-Path -LiteralPath $keystoreProps)) {
    throw "keystore.properties not found: public APK must be signed with the configured keystore"
}
$keystoreText = [System.IO.File]::ReadAllText($keystoreProps)
if ($keystoreText -notmatch '(?m)^storeFile=(.+)$') {
    throw "storeFile is missing in keystore.properties"
}
$releaseStoreFile = Join-Path $PSScriptRoot $Matches[1].Trim()
if (-not (Test-Path -LiteralPath $releaseStoreFile)) {
    throw "Signing keystore not found: $releaseStoreFile"
}

$gradleFile = Join-Path $PSScriptRoot "app\build.gradle.kts"
$content = [System.IO.File]::ReadAllText($gradleFile)

if ($content -notmatch 'versionCode = (\d+)') { throw "versionCode not found in app/build.gradle.kts" }
$currentCode = [int]$Matches[1]
if ($content -notmatch 'versionName = "([^"]+)"') { throw "versionName not found in app/build.gradle.kts" }
$currentName = $Matches[1]

if ($currentName -eq $Version) {
    throw "versionName is already $Version; bump it to a new version"
}

$newCode = $currentCode + 1
$updated = $content -replace 'versionCode = \d+', "versionCode = $newCode"
$updated = $updated -replace 'versionName = "[^"]+"', "versionName = `"$Version`""
[System.IO.File]::WriteAllText($gradleFile, $updated, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "Version: $currentName ($currentCode) -> $Version ($newCode)"
Write-Host "Building public APK..."
& (Join-Path $PSScriptRoot "gradlew.bat") assemblePublic --console=plain
if ($LASTEXITCODE -ne 0) {
    throw "assemblePublic failed"
}

$built = Join-Path $PSScriptRoot "app\build\outputs\apk\public\app-public.apk"
if (-not (Test-Path -LiteralPath $built)) {
    throw "Public APK not found at $built"
}
$distDir = Join-Path $PSScriptRoot "dist"
if (-not (Test-Path -LiteralPath $distDir)) {
    New-Item -ItemType Directory -Path $distDir | Out-Null
}
$asset = Join-Path $distDir "Solver.apk"
Copy-Item -LiteralPath $built -Destination $asset -Force
$hash = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash
Write-Host "Built $asset"
Write-Host "SHA256: $hash"

if ($Publish) {
    if ([string]::IsNullOrWhiteSpace($NotesFile)) {
        throw "-Publish requires -NotesFile with the owner-approved release notes"
    }
    if (-not (Test-Path -LiteralPath $NotesFile)) {
        throw "Notes file not found: $NotesFile"
    }
    $tag = "v$Version"
    $title = "Solver $Version"
    Write-Host "Creating GitHub release $tag ..."
    & gh release create $tag $asset --title $title --notes-file $NotesFile
    if ($LASTEXITCODE -ne 0) {
        throw "gh release create failed"
    }
    Write-Host "Release $tag published."
} else {
    Write-Host ""
    Write-Host "Next steps:"
    Write-Host "  1. Test the APK on an emulator or device."
    Write-Host "  2. Commit app/build.gradle.kts together with the code changes."
    Write-Host "  3. Publish with -Publish -NotesFile <file> when the owner approves the release."
}
