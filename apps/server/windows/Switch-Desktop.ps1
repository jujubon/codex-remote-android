# Inspect by default. A close request must identify the same shared desktop,
# launcher and app server observed before the phone's account switch.
param([string]$Expected = '', [switch]$Tray)
$ErrorActionPreference = 'Stop'
$session = (Get-Process -Id $PID).SessionId
$filter = "SessionId=$session AND (Name='ChatGPT.exe' OR Name='node.exe' OR Name='codex.exe' OR Name='CockpitCodexCli.exe' OR Name='CodexShortcut.exe')"
$rows = @(Get-CimInstance Win32_Process -Filter $filter)
$main = @($rows | Where-Object { $_.Name -eq 'ChatGPT.exe' -and $_.CommandLine -notmatch '(?:^|\s)--type=' })
function Result($kind, $identity = '', $server = 0) {
    @{ kind = $kind; identity = $identity; server = $server } | ConvertTo-Json -Compress
}
function Find-ReconnectedServer($launchers, $binary) {
    # A reconnected window belongs to a fresh launcher. Its app-server is
    # still a child of the original launcher, never of the phone companion.
    try {
        if (@($launchers).Count -ne 1) { return }
        $file = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote\shared-endpoint.dpapi'
        $encrypted = [IO.File]::ReadAllText($file)
        if ($encrypted -eq 'offline') { return }
        $secret = ConvertTo-SecureString $encrypted
        try { $entry = [Net.NetworkCredential]::new('', $secret).Password | ConvertFrom-Json }
        finally { $secret.Dispose() }
        if (!$entry.lease -or !$entry.instance -or $entry.launcher -ne $launchers[0].ProcessId -or
            $entry.launcherBirth -cne [string](Get-Process -Id $entry.launcher).StartTime.ToUniversalTime().Ticks) { return }
        $child = $rows | Where-Object { $_.ProcessId -eq $entry.pid -and $_.ExecutablePath -eq $binary -and
            $_.CommandLine -match 'app-server --listen ws://127\.0\.0\.1:' }
        if (!$child -or $entry.workerBirth -cne [string](Get-Process -Id $entry.pid).StartTime.ToUniversalTime().Ticks) { return }
        $original = $rows | Where-Object { $_.ProcessId -eq $child.ParentProcessId -and $_.Name -eq 'node.exe' -and
            $_.CreationDate -le $child.CreationDate -and $_.CommandLine -match '\\apps\\server\\dist\\start-(shared|cockpit)\.js(?:"|\s|$)' }
        if ($original) { return $child }
        # The original launcher may have crashed. The recovery manager is
        # recorded only after checking the same worker, profile and login.
        if ($entry.manager -and $entry.managerBirth -ceq [string](Get-Process -Id $entry.manager).StartTime.ToUniversalTime().Ticks) {
            $manager = $rows | Where-Object { $_.ProcessId -eq $entry.manager -and $_.Name -eq 'node.exe' -and
                $_.CommandLine -match '\\apps\\server\\dist\\start-(shared|cockpit)\.js(?:"|\s|$)' }
            if ($manager) { return $child }
        }
    } catch { return }
}
if ($main.Count -gt 1) { Result 'multiple'; return }
if (!$main.Count) {
    if ($rows.Name -contains 'CodexShortcut.exe' -or $rows.Name -contains 'ChatGPT.exe') { Result 'starting' } else { Result 'absent' }
    return
}
$app = $main[0]
$identity = "$($app.ProcessId)-$($app.CreationDate.ToUniversalTime().Ticks)"
if (!$app.CommandLine -or $app.ExecutablePath -notmatch '\\WindowsApps\\OpenAI\.Codex_[^\\]+_2p2nqsd0c76g0\\app\\ChatGPT\.exe$' -or
    $app.CommandLine -match '(?:^|\s)"?--(user-data-dir|profile-directory)(=|\s)') { Result 'unknown'; return }
$owner = $rows | Where-Object { $_.ProcessId -eq $app.ParentProcessId -and $_.Name -eq 'node.exe' -and
    $_.CreationDate -le $app.CreationDate -and $_.CommandLine -match '\\apps\\server\\dist\\start-shared\.js(?:"|\s|$)' }
if (!$owner) {
    if ($app.CommandLine -match 'chatgpt-desktop\.exe') { Result 'unknown'; return }
    # A native Cockpit window owns the adapter, not the other way around.
    # Recognize its shared connection but never authorize a tray kill here.
    $utility = @($rows | Where-Object { $_.ParentProcessId -eq $app.ProcessId -and
        $_.ExecutablePath -eq $app.ExecutablePath -and $_.CreationDate -ge $app.CreationDate })
    $parents = @($app.ProcessId) + @($utility.ProcessId)
    $path = Join-Path $env:USERPROFILE '.codex-mobile-remote\CodexShortcut\CockpitCodexCli.exe'
    $adapter = @($rows | Where-Object { $_.ParentProcessId -in $parents -and $_.ExecutablePath -eq $path -and
        $_.CreationDate -ge $app.CreationDate -and $_.CommandLine -match '\bapp-server\b' -and $_.CommandLine -notmatch '--startup-oauth' })
    if ($adapter.Count) {
        $nodes = @($rows | Where-Object { $_.Name -eq 'node.exe' -and $_.ParentProcessId -in $adapter.ProcessId -and
            $_.CommandLine -match '\\apps\\server\\dist\\start-cockpit\.js(?:"|\s|$)' })
        $cli = Join-Path (Split-Path -Parent $app.ExecutablePath) 'resources\codex.exe'
        $servers = @($rows | Where-Object { $_.ParentProcessId -in $nodes.ProcessId -and $_.ExecutablePath -eq $cli -and
            $_.CommandLine -match 'app-server --listen ws://127\.0\.0\.1:' })
        if (!$servers.Count) { $servers = @(Find-ReconnectedServer $nodes $cli) }
        if ($servers.Count -eq 1) { Result 'cockpit' $identity $servers[0].ProcessId; return }
        # The adapter can fall back to the packaged CLI over native stdio.
        # Only Cockpit may replace that window. Never request a shared close.
        if (!$servers.Count -and !$nodes.Count -and $adapter.Count -eq 1) {
            $native = @($rows | Where-Object {
                $_.ParentProcessId -eq $adapter[0].ProcessId -and $_.ExecutablePath -eq $cli -and
                $_.CreationDate -ge $adapter[0].CreationDate -and
                $_.CommandLine -match '(?:^|\s)"?app-server"?(?:\s|$)' -and
                $_.CommandLine -notmatch '--(startup-oauth|listen|user-data-dir|profile-directory)\b'
            })
            if ($native.Count -eq 1) { Result 'normal' $identity; return }
        }
        Result 'unknown'; return
    }
    Result 'normal' $identity
    return
}
$cli = Join-Path (Split-Path -Parent $app.ExecutablePath) 'resources\codex.exe'
$servers = @($rows | Where-Object { $_.ParentProcessId -eq $owner.ProcessId -and $_.ExecutablePath -eq $cli -and
    $_.CreationDate -ge $owner.CreationDate -and $_.CommandLine -match 'app-server --listen ws://127\.0\.0\.1:' })
if (!$servers.Count) { $servers = @(Find-ReconnectedServer @($owner) $cli) }
if ($servers.Count -ne 1) { Result 'unknown'; return }
$server = $servers[0].ProcessId
$identity += "-$($owner.ProcessId)-$server"
if (!$Expected) { Result 'shared' $identity $server; return }
if ($Expected -cne $identity) { Result 'changed'; return }
$process = Get-Process -Id $app.ProcessId
try {
    # Keep the process handle open across the identity check and wait.
    $null = $process.Handle
    if ($process.Path -ne $app.ExecutablePath -or
        [Math]::Abs($process.StartTime.ToUniversalTime().Ticks - $app.CreationDate.ToUniversalTime().Ticks) -gt 10) {
        Result 'changed'; return
    }
    if ($Tray) {
        # MainWindowHandle alone misses owned dialogs. Inspect every visible
        # top-level window for the package, including titleless confirmations.
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RoveWindows {
    delegate bool Callback(IntPtr h, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr state);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    public static bool Hidden(uint[] ids) {
        return EnumWindows(delegate(IntPtr h, IntPtr state) {
            if (!IsWindowVisible(h)) return true;
            uint id;
            return GetWindowThreadProcessId(h, out id) != 0 && Array.IndexOf(ids, id) < 0;
        }, IntPtr.Zero);
    }
}
"@
        function Test-Hidden {
            $ids = @(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session | ForEach-Object Id)
            return ($ids -contains $app.ProcessId) -and [RoveWindows]::Hidden([uint32[]]$ids)
        }
        if (!(Test-Hidden)) { Result 'pending'; return }
        [Console]::Out.WriteLine('check-exit')
        [Console]::Out.Flush()
        # Only the caller with a live read-only RPC can approve this step.
        if ([Console]::In.ReadLine() -cne 'approved' -or !(Test-Hidden)) { Result 'pending'; return }
        if (!$process.HasExited) {
            $process.Kill()
            if (!$process.WaitForExit(4000)) { Result 'pending'; return }
        }
    } elseif (!$process.HasExited) {
        if ($process.MainWindowHandle -ne 0 -and !$process.CloseMainWindow()) { Result 'pending'; return }
        if (!$process.WaitForExit(5000)) { Result 'pending'; return }
    }
    Result 'closed'
} finally { $process.Dispose() }
