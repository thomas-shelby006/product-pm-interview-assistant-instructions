[CmdletBinding()]
param(
    [string]$ExtensionDir = '',
    [string]$ProfileDir = '',
    [string]$BrowserExe = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    [string]$ExtensionId = '',
    [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$defaultSource = Join-Path $PSScriptRoot 'extension'
$defaultDeploy = Join-Path $repo 'runtime\extension\__pmia012_deploy'
try {
    $common = (& git -C $repo rev-parse --path-format=absolute --git-common-dir 2>$null).Trim()
    if ($LASTEXITCODE -eq 0 -and $common) {
        $mainDeploy = Join-Path (Split-Path $common -Parent) 'runtime\extension\__pmia012_deploy'
        if (Test-Path -LiteralPath $mainDeploy) { $defaultDeploy = $mainDeploy }
    }
} catch {}
if (-not $ExtensionDir) {
    $ExtensionDir = if (Test-Path -LiteralPath $defaultDeploy) { $defaultDeploy } else { $defaultSource }
}
$ExtensionDir = (Resolve-Path -LiteralPath $ExtensionDir).Path
$manifestPath = Join-Path $ExtensionDir 'manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { throw "PMIA extension manifest not found: $manifestPath" }
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.version -ne '0.12.1' -or $manifest.background.service_worker -ne 'simple/service-worker.js') {
    throw "Expected verified PMIA 0.12.1, found $($manifest.version) at $ExtensionDir"
}
if (-not $ProfileDir) { $ProfileDir = Join-Path $env:LOCALAPPDATA 'PMInterviewAssistant\EdgeProfile' }
$ProfileDir = [IO.Path]::GetFullPath($ProfileDir)
$normalEdge = Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data'
if ($ProfileDir.TrimEnd('\').Equals($normalEdge.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Refusing to inject extensions into the regular Edge profile. Choose a dedicated PMIA directory.'
}
if (-not $ExtensionId) {
    # Unpacked Edge IDs are derived from the absolute extension folder path on this machine.
    $pathForId = $ExtensionDir
    if ($pathForId.Length -ge 2 -and $pathForId[0] -ge 'a' -and $pathForId[0] -le 'z' -and $pathForId[1] -eq ':') {
        $pathForId = $pathForId.Substring(0,1).ToUpperInvariant() + $pathForId.Substring(1)
    }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha.ComputeHash([System.Text.Encoding]::Unicode.GetBytes($pathForId))
    } finally {
        $sha.Dispose()
    }
    $hex = -join ($hash[0..15] | ForEach-Object { $_.ToString('x2') })
    $ExtensionId = -join ($hex.ToCharArray() | ForEach-Object {
        [char]([int][char]'a' + [Convert]::ToInt32([string]$_, 16))
    })
}
if ($ExtensionId -notmatch '^[a-p]{32}$') { throw 'Extension ID must contain 32 letters from a to p.' }
if ($ValidateOnly) {
    Write-Output "PMIA_LAUNCH_VALID version=$($manifest.version) extension=$ExtensionDir id=$ExtensionId profile=$ProfileDir"
    exit 0
}
if (-not (Test-Path -LiteralPath $BrowserExe)) { throw "Microsoft Edge not found: $BrowserExe" }
New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null
$studio = "chrome-extension://$ExtensionId/studio/index.html"
$baseArgs = @(
    ('--user-data-dir="' + $ProfileDir + '"'),
    ('--disable-extensions-except="' + $ExtensionDir + '"'),
    ('--load-extension="' + $ExtensionDir + '"'),
    '--no-first-run'
)
function Get-PmiaBrowserProcesses {
    @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq 'msedge.exe' -and $_.CommandLine -like ('*' + $ProfileDir + '*') -and $_.CommandLine -notlike '*--type=*'
    })
}
function Test-PmiaBrowserWindow {
    foreach ($proc in Get-PmiaBrowserProcesses) {
        $live = Get-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue
        if ($live -and $live.MainWindowHandle -ne 0) { return $true }
    }
    return $false
}
function Get-PmiaExtensionState {
    $secure = Join-Path $ProfileDir 'Default\Secure Preferences'
    if (-not (Test-Path -LiteralPath $secure)) { return $null }
    try {
        $stream = [IO.File]::Open($secure, 'Open', 'Read', 'ReadWrite')
        try { $json = (New-Object IO.StreamReader($stream)).ReadToEnd() | ConvertFrom-Json }
        finally { $stream.Dispose() }
        return $json.extensions.settings.$ExtensionId
    } catch { return $null }
}
function Close-PmiaBlankWindows {
    $profilePids = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq 'msedge.exe' -and $_.CommandLine -like ('*' + $ProfileDir + '*')
    } | ForEach-Object { [int]$_.ProcessId })
    if (-not $profilePids.Count) { return }
    if (-not ('PmiaWinClose' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class PmiaWinClose {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint procId);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
}
"@
    }
    $close = [PmiaWinClose+EnumProc]{
        param($hwnd, $lp)
        if (-not [PmiaWinClose]::IsWindowVisible($hwnd)) { return $true }
        $sb = New-Object System.Text.StringBuilder 512
        [void][PmiaWinClose]::GetWindowText($hwnd, $sb, $sb.Capacity)
        $title = $sb.ToString()
        $procId = 0
        [void][PmiaWinClose]::GetWindowThreadProcessId($hwnd, [ref]$procId)
        if ($profilePids -contains [int]$procId -and ($title -like '*about:blank*' -or $title -eq 'New tab' -or $title -eq 'New Tab')) {
            [void][PmiaWinClose]::PostMessage($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
        }
        return $true
    }
    [void][PmiaWinClose]::EnumWindows($close, [IntPtr]::Zero)
}
function Enable-PmiaDeveloperMode {
    $prefPath = Join-Path $ProfileDir 'Default\Preferences'
    if (-not (Test-Path -LiteralPath $prefPath)) { return }
    $raw = [IO.File]::ReadAllText($prefPath)
    if ($raw -match '"developer_mode"\s*:\s*true') { return }
    if ($raw -match '"developer_mode"\s*:\s*false') {
        $raw = [regex]::Replace($raw, '"developer_mode"\s*:\s*false', '"developer_mode":true', 1)
    } elseif ($raw -match '"ui"\s*:\s*\{') {
        $raw = [regex]::Replace($raw, '("ui"\s*:\s*\{)', '$1"developer_mode":true,', 1)
    } else { return }
    [IO.File]::WriteAllText($prefPath, $raw)
}
$primary = Get-PmiaBrowserProcesses
if (-not $primary.Count) {
    Enable-PmiaDeveloperMode
    # Chromium may navigate before a command-line-loaded extension is registered.
    # Start the dedicated profile first, then wait for the Edge window and PMIA registration.
    # Do not depend on the Open PMIA Studio toolbar button; it is often hidden or renamed.
    Start-Process -FilePath $BrowserExe -ArgumentList ($baseArgs + @('--new-window','about:blank')) | Out-Null
    $ready = $false
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline -and -not $ready) {
        Start-Sleep -Milliseconds 250
        if (-not (Test-PmiaBrowserWindow)) { continue }
        $entry = Get-PmiaExtensionState
        if (-not $entry) { continue }
        $reasons = @($entry.disable_reasons | Where-Object { $_ -ne $null -and "$_" -ne '' })
        if ($reasons.Count) {
            throw "PMIA is installed but disabled in the dedicated Edge profile (disable_reasons=$($reasons -join ',')). Enable Developer mode on edge://extensions."
        }
        $ready = $true
    }
    if (-not $ready) {
        throw "PMIA Edge started, but the extension did not become ready. Check edge://extensions in the dedicated profile."
    }
}
$opened = $null
for ($attempt = 1; $attempt -le 4; $attempt++) {
    $opened = Start-Process -FilePath $BrowserExe -ArgumentList ($baseArgs + @('--new-window', $studio)) -PassThru
    $studioDeadline = (Get-Date).AddSeconds(8)
    while ((Get-Date) -lt $studioDeadline) {
        $studioWindow = @(Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*PMIA Studio*' })
        if ($studioWindow.Count) { break }
        Start-Sleep -Milliseconds 250
    }
    if (@(Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*PMIA Studio*' }).Count) { break }
}
if (-not @(Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*PMIA Studio*' }).Count) {
    throw "PMIA Studio window did not open. Check edge://extensions in the dedicated profile."
}
for ($blankPass = 1; $blankPass -le 8; $blankPass++) {
    Close-PmiaBlankWindows
    Start-Sleep -Milliseconds 250
}
Write-Output "PMIA_STUDIO_STARTED pid=$($opened.Id) extension=$ExtensionDir profile=$ProfileDir"
