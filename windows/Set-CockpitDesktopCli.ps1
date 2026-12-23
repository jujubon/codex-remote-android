# Windows PowerShell. Opt in after Set-CockpitShared.ps1. The variable is read
# only by Cockpit for its default desktop. Leave other CLI overrides untouched.
param([switch]$Restore)
$ErrorActionPreference = 'Stop'
$key = 'COCKPIT_CODEX_DESKTOP_CLI_PATH'
$folder = Join-Path $env:USERPROFILE '.codex-mobile-remote\CodexShortcut'
$target = Join-Path $folder 'CockpitCodexCli.exe'
$current = [Environment]::GetEnvironmentVariable($key, 'User')
if ($current -and $current -ne $target) { throw 'A different Cockpit desktop CLI is already configured.' }
if ($Restore) {
    if ($current -eq $target) { [Environment]::SetEnvironmentVariable($key, $null, 'User') }
    Write-Output 'Native Cockpit CLI restored. Reopen Cockpit Tools.'
    return
}
if ([Environment]::GetEnvironmentVariable($key,'Machine') -or ($env:COCKPIT_CODEX_DESKTOP_CLI_PATH -and $env:COCKPIT_CODEX_DESKTOP_CLI_PATH -ne $target)) {
    throw 'Existing Cockpit desktop CLI override. Nothing changed.'
}
$source = Join-Path $PSScriptRoot 'CockpitCodexCli.exe'
$node = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
$settings = Get-Content -Encoding UTF8 -Raw (Join-Path $env:LOCALAPPDATA 'CodexMobileRemote\DesktopLifecycle\settings.json') | ConvertFrom-Json
if (!$settings.enabled -or $settings.companion -ne (Join-Path $PSScriptRoot 'Start-CodexMobile.ps1')) { throw 'Use the running companion installation.' }
foreach ($path in @($source, $node, (Join-Path $PSScriptRoot 'apps\server\dist\start-cockpit.js'), (Join-Path $folder 'CodexShortcut.exe'))) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw 'Missing shared launcher or runtime.' }
}
if (((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint))) {
    throw 'Unexpected redirection in launcher directory.'
}
$package = Get-AppxPackage OpenAI.Codex | Where-Object { $_.Status -eq 'Ok' -and $_.PublisherId -eq '2p2nqsd0c76g0' } | Sort-Object Version -Descending | Select-Object -First 1
if (!$package -or !(Test-Path (Join-Path $package.InstallLocation 'app\resources\codex.exe'))) { throw 'Desktop CLI missing.' }
$hash = (Get-FileHash -LiteralPath $source).Hash
if (!(Test-Path -LiteralPath $target)) {
    [IO.File]::Copy($source,$target)
} elseif ((Get-FileHash -LiteralPath $target).Hash -ne $hash) {
    if (!$current) { throw 'Existing unmanaged adapter. Nothing replaced.' }
    $staged = Join-Path $folder ([guid]::NewGuid().ToString('N') + '.tmp')
    [IO.File]::Copy($source,$staged)
    [IO.File]::Replace($staged,$target,($target + '.previous'))
}
if ((Get-FileHash -LiteralPath $target).Hash -ne $hash) { throw 'Adapter verification failed.' }
$rootFile = Join-Path $folder 'desktop-root.txt'
if ((Test-Path -LiteralPath $rootFile) -and ((Get-Item -LiteralPath $rootFile).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected desktop root redirection.' }
[IO.File]::WriteAllText($rootFile,$package.InstallLocation,[Text.UTF8Encoding]::new($false))
if (!$current) { [Environment]::SetEnvironmentVariable($key, $target, 'User') }
if ([Environment]::GetEnvironmentVariable($key, 'User') -ne $target) { throw 'Could not verify Cockpit desktop CLI setting.' }
Write-Output 'Cockpit desktop CLI configured. Reopen Cockpit Tools.'
