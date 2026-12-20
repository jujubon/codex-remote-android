# Opt-in integration with Cockpit Tools' "restart specified app" setting.
# Preserve the real Codex executable path and leave automatic switching alone.
param([switch]$Restore)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:USERPROFILE '.codex-mobile-remote\CodexShortcut'
$exe = Join-Path $folder 'CodexShortcut.exe'
$backup = Join-Path $folder 'cockpit-launch-before.json'
$dir = Join-Path $env:USERPROFILE '.cockpit_tools'
$preference = Join-Path $env:USERPROFILE '.cockpit_tools-data-root.json'
if ($env:COCKPIT_TOOLS_DATA_DIR) { $dir = $env:COCKPIT_TOOLS_DATA_DIR }
elseif (Test-Path -LiteralPath $preference) { $dir = [IO.File]::ReadAllText($preference) | ConvertFrom-Json }
if ($dir -isnot [string] -or $dir -notmatch '^[a-zA-Z]:[\\/]') { throw 'Expected a local Cockpit Tools profile.' }
$path = Join-Path $dir 'config.json'
if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw 'Cockpit Tools configuration unavailable.' }
if (!$Restore -and (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $folder 'Original.lnk')))) {
    throw 'Enable the RoveDock desktop shortcut first.'
}
$shared = [ordered]@{
    codex_launch_on_switch = $false
    codex_specified_app_path = $exe
    codex_restart_specified_app_on_switch = $true
}
function Test-Options($Config, $Expected) {
    foreach ($key in $shared.Keys) {
        if ($null -eq $Config.$key -or $null -eq $Expected.$key -or
            $Config.$key.GetType() -ne $Expected.$key.GetType() -or $Config.$key -cne $Expected.$key) { return $false }
    }
    return $true
}

# Use the same lock as Cockpit and replace only the three top-level scalar
# fields. Never round-trip other settings through PowerShell JSON serialization.
$lock = [IO.File]::Open((Join-Path $dir 'config.json.lock'), 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
$utf8 = New-Object Text.UTF8Encoding($false)
try {
    $lock.Lock(0,1)
    $raw = [IO.File]::ReadAllText($path)
    try { $current = $raw | ConvertFrom-Json } catch { throw 'Invalid Cockpit configuration.' }
    $original = [ordered]@{}
    foreach ($key in $shared.Keys) { $original[$key] = $current.$key }
    if ($original.codex_launch_on_switch -isnot [bool] -or $original.codex_restart_specified_app_on_switch -isnot [bool] -or
        $original.codex_specified_app_path -isnot [string]) { throw 'Unsupported Cockpit configuration.' }
    if ($Restore) {
        $desired = [IO.File]::ReadAllText($backup) | ConvertFrom-Json
        if (Test-Options $current $desired) { return }
        if (!(Test-Options $current $shared)) { throw 'Launch settings changed since setup. No changes made.' }
    } else {
        if (Test-Options $current $shared) { return }
        if ($original.codex_specified_app_path -or $original.codex_restart_specified_app_on_switch) {
            throw 'Cockpit already has a specified app. No changes made.'
        }
        if (Test-Path -LiteralPath $backup) {
            if (!(Test-Options $current ([IO.File]::ReadAllText($backup) | ConvertFrom-Json))) { throw 'Backup differs from current settings.' }
        } else {
            [IO.File]::WriteAllText($backup, ($original | ConvertTo-Json -Compress), $utf8)
        }
        $desired = $shared
    }
    $next = $raw
    foreach ($key in $shared.Keys) {
        $pattern = '(?m)^([ \t]*"' + $key + '"[ \t]*:[ \t]*)(true|false|"(?:[^"\\\r\n]|\\.)*")(?=[ \t]*,?[ \t]*\r?$)'
        $matchesForKey = [regex]::Matches($next, $pattern)
        if ($matchesForKey.Count -ne 1) { throw 'Expected one top-level launch option.' }
        $value = $matchesForKey[0].Groups[2]
        $next = $next.Remove($value.Index, $value.Length).Insert($value.Index, ($desired.$key | ConvertTo-Json -Compress))
    }
    try { $verify = $next | ConvertFrom-Json } catch { throw 'Failed to verify launch options.' }
    if (!(Test-Options $verify $desired) -or [IO.File]::ReadAllText($path) -cne $raw) { throw 'Configuration changed.' }
    $stage = Join-Path $dir ('config-' + [guid]::NewGuid().ToString('N') + '.tmp')
    [IO.File]::WriteAllText($stage, $next, $utf8)
    [IO.File]::Replace($stage, $path, [System.Management.Automation.Language.NullString]::Value)
    Write-Output 'Cockpit launch settings saved. Reload Cockpit settings before switching accounts.'
} finally { $lock.Dispose() }
