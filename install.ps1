<#
.SYNOPSIS
    Windows installer for entire-view.

.DESCRIPTION
    Downloads a released entire-view Windows binary from GitHub and installs it,
    per-user, to %USERPROFILE%\.entire-view\bin\entire-view.exe (mirrors the
    unix installer's ~/.entire-view/bin layout).

    Intended to be run as a one-liner:

        irm https://raw.githubusercontent.com/itsmeyaw/entire-view/main/install.ps1 | iex

    Environment variables:
        ENTIRE_VIEW_VERSION  Pin a specific release (e.g. "1.2.3" or "v1.2.3").
                             When unset, the latest release is installed.

    This script does NOT modify PATH or the registry. It prints a hint so you
    can add the install directory to your PATH yourself.
#>

# Fail fast on any error and treat unset-variable / pipeline errors seriously.
$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# Constants: the FROZEN release contract (see .github/workflows/release.yml).
# ---------------------------------------------------------------------------
$Repo        = 'itsmeyaw/entire-view'
$Platform    = 'windows-x64'                                     # the only Windows target we ship
$InstallDir  = Join-Path $env:USERPROFILE '.entire-view\bin'     # per-user, tool-owned
$ExeName     = 'entire-view.exe'
$LatestApi   = "https://api.github.com/repos/$Repo/releases/latest"
$UserAgent   = 'entire-view-installer'                            # GitHub API requires a UA header

# ---------------------------------------------------------------------------
# 0. Robustness: force TLS 1.2 for older Windows PowerShell (5.1) where the
#    default may be TLS 1.0/1.1 and GitHub will refuse the connection.
# ---------------------------------------------------------------------------
try {
    [Net.ServicePointManager]::SecurityProtocol =
        [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # PowerShell 7+ negotiates TLS on its own; ignore if the enum member is absent.
}

# ---------------------------------------------------------------------------
# 1. Guard: must be running on Windows.
# ---------------------------------------------------------------------------
# $IsWindows exists on PowerShell 6+. On Windows PowerShell 5.1 it is undefined,
# and 5.1 only ever runs on Windows, so treat "undefined" as Windows.
$onWindows = $true
if (Test-Path variable:IsWindows) {
    $onWindows = $IsWindows
}
if (-not $onWindows) {
    throw "entire-view's PowerShell installer only supports Windows. On macOS or Linux, use the shell installer (install.sh) instead."
}

# ---------------------------------------------------------------------------
# 1b. Detect architecture. We only ship windows-x64 (there is no windows-arm64).
# ---------------------------------------------------------------------------
# Prefer the runtime's OS architecture; fall back to the environment variable.
$arch = $null
try {
    $arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
} catch {
    $arch = $env:PROCESSOR_ARCHITECTURE
}

$archUpper = if ($arch) { $arch.ToUpperInvariant() } else { '' }

switch -Wildcard ($archUpper) {
    'X64'    { break }   # RuntimeInformation.OSArchitecture => "X64"
    'AMD64'  { break }   # $env:PROCESSOR_ARCHITECTURE => "AMD64"
    'ARM64'  {
        throw "Unsupported architecture: $arch. There is no windows-arm64 build of entire-view. Native ARM64 support is not available; you may be able to run the x64 build under emulation, but this installer will not install it automatically."
    }
    default  {
        throw "Unsupported architecture: '$arch'. entire-view only ships a windows-x64 (64-bit Intel/AMD) build."
    }
}

Write-Host "entire-view installer" -ForegroundColor Cyan
Write-Host "Platform : $Platform"
Write-Host "Detected : $arch"

# ---------------------------------------------------------------------------
# 2. Resolve the release version.
#    - Default: 'latest' -> query the GitHub API for the newest release tag.
#    - Pinned:  $env:ENTIRE_VIEW_VERSION -> accept "1.2.3" or "v1.2.3".
#
#    Two derived values, per the frozen contract:
#      $Tag     = git tag,   ALWAYS has a leading "v"  (used in the URL path)
#      $Version = asset part, NEVER has a leading "v"  (used in the filename)
# ---------------------------------------------------------------------------
$pinned = $env:ENTIRE_VIEW_VERSION

if ([string]::IsNullOrWhiteSpace($pinned)) {
    Write-Host "Version  : latest (querying GitHub API)"
    try {
        $release = Invoke-RestMethod -Uri $LatestApi -Headers @{ 'User-Agent' = $UserAgent }
    } catch {
        throw "Failed to query the latest release from $LatestApi : $($_.Exception.Message)"
    }
    $Tag = $release.tag_name
    if ([string]::IsNullOrWhiteSpace($Tag)) {
        throw "The GitHub API response did not include a tag_name; cannot determine the latest version."
    }
} else {
    # Normalize the pinned value: strip a single leading "v" for the asset name.
    $Tag = if ($pinned -match '^[vV]') { $pinned } else { "v$pinned" }
    Write-Host "Version  : $Tag (pinned via ENTIRE_VIEW_VERSION)"
}

# Derive the numeric version (no leading "v") for the archive filename.
$Version = $Tag -replace '^[vV]', ''

# ---------------------------------------------------------------------------
# 3. Build the download URL (frozen contract).
# ---------------------------------------------------------------------------
$AssetName   = "entire-view-$Version-$Platform.zip"
$DownloadUrl = "https://github.com/$Repo/releases/download/$Tag/$AssetName"

Write-Host "Asset    : $AssetName"
Write-Host "URL      : $DownloadUrl"

# ---------------------------------------------------------------------------
# 4. Download + extract into a temp dir, then install. Always clean up temp.
# ---------------------------------------------------------------------------
$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("entire-view-install-" + [System.Guid]::NewGuid().ToString('N'))

try {
    New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

    $zipPath = Join-Path $tmpDir $AssetName

    # --- Download the archive. ---
    Write-Host ""
    Write-Host "Downloading $AssetName ..."
    try {
        Invoke-WebRequest -Uri $DownloadUrl -OutFile $zipPath -Headers @{ 'User-Agent' = $UserAgent }
    } catch {
        throw "Download failed from $DownloadUrl : $($_.Exception.Message)"
    }

    # --- Extract the archive. ---
    $extractDir = Join-Path $tmpDir 'extracted'
    Write-Host "Extracting ..."
    try {
        Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force
    } catch {
        throw "Failed to extract $zipPath : $($_.Exception.Message)"
    }

    # --- Locate entire-view.exe (contract puts it at the archive root, but
    #     search recursively to be safe). ---
    $exe = Get-ChildItem -Path $extractDir -Filter $ExeName -Recurse -File |
        Select-Object -First 1
    if ($null -eq $exe) {
        throw "Extraction succeeded but $ExeName was not found inside $AssetName."
    }

    # --- Install: create the dir and copy the binary, overwriting if present. ---
    if (-not (Test-Path -LiteralPath $InstallDir)) {
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    }
    $destPath = Join-Path $InstallDir $ExeName
    Write-Host "Installing to $destPath ..."
    Copy-Item -LiteralPath $exe.FullName -Destination $destPath -Force
} finally {
    # --- Always remove the temp dir, whatever happened above. ---
    if (Test-Path -LiteralPath $tmpDir) {
        Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# ---------------------------------------------------------------------------
# 5. Success + PATH hint. We deliberately do NOT modify PATH persistently.
# ---------------------------------------------------------------------------
Write-Host ""
Write-Host "entire-view $Version installed successfully." -ForegroundColor Green
Write-Host "  Location: $destPath"
Write-Host ""

# Is the install dir already on PATH for this session?
$onPath = $false
if ($env:Path) {
    $onPath = ($env:Path -split ';') -contains $InstallDir
}

if ($onPath) {
    Write-Host "'$InstallDir' is already on your PATH. Run:  entire-view --version"
} else {
    Write-Host "The install directory is not on your PATH yet." -ForegroundColor Yellow
    Write-Host "To use 'entire-view' in THIS session, run:"
    Write-Host "    `$env:Path = `"`$env:Path;$InstallDir`""
    Write-Host ""
    Write-Host "To make it permanent, add this directory to your user PATH via"
    Write-Host "System Settings > Environment Variables (or 'setx PATH'):"
    Write-Host "    %USERPROFILE%\.entire-view\bin"
    Write-Host ""
    Write-Host "Or run it directly right now:"
    Write-Host "    & `"$destPath`" --version"
}
