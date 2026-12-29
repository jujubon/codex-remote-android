param([ValidateSet('read','write','retire')][string]$Mode, [string]$File)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
function Test-SameProcess([int]$ProcessId, [string]$Birth) {
    if ($ProcessId -le 0 -or !$Birth) { throw 'Unknown manager identity' }
    try { $item = [Diagnostics.Process]::GetProcessById($ProcessId) }
    catch [ArgumentException] { return $false }
    try { return [string]$item.StartTime.ToUniversalTime().Ticks -ceq $Birth }
    finally { $item.Dispose() }
}
function Test-CurrentWindow($Row) {
    $active = Join-Path (Split-Path (Split-Path $File -Parent) -Parent) 'shared-endpoint.dpapi'
    if (![IO.File]::Exists($active)) { return $false }
    $saved = [IO.File]::ReadAllText($active)
    if ($saved -eq 'offline') { return $false }
    $value = ConvertTo-SecureString $saved
    try { $window = [Net.NetworkCredential]::new('', $value).Password | ConvertFrom-Json }
    finally { $value.Dispose() }
    if ($window.pid -ne $Row.pid -or $window.instance -cne $Row.instance) { return $false }
    return Test-SameProcess $window.launcher $window.launcherBirth
}
if ($Mode -eq 'write') {
    $plain = [Console]::In.ReadToEnd()
    $message = $plain | ConvertFrom-Json
    if (!$message.pid) { throw 'Missing owner' }
    # A previous desktop may finish shutting down after a new account has
    # already connected. Only the current owner can mark its endpoint offline.
    $gate = [Threading.Mutex]::new($false, 'Local\RoveDock.SharedEndpoint')
    $owned = $false
    try {
        try { $owned = $gate.WaitOne(4000) } catch [Threading.AbandonedMutexException] { $owned = $true }
        if (!$owned) { throw 'Endpoint busy' }
        if (!$message.token) {
            if (![IO.File]::Exists($File)) { return }
            $saved = [IO.File]::ReadAllText($File)
            if ($saved -eq 'offline') { return }
            $prior = ConvertTo-SecureString $saved
            try { $instance = [Net.NetworkCredential]::new('', $prior).Password | ConvertFrom-Json }
            finally { $prior.Dispose() }
            if ($instance.pid -ne $message.pid) { return }
            if ($instance.lease -and $instance.lease -cne $message.lease) { return }
            $data = 'offline'
        } else {
            if ($message.instance) {
                $worker = Get-Process -Id ([int]$message.pid)
                if ($worker.ProcessName -ne 'codex') { throw 'Unexpected worker' }
                $ticks = [string]$worker.StartTime.ToUniversalTime().Ticks
                if ($message.workerBirth -and $message.workerBirth -cne $ticks) { throw 'Original worker exited' }
                $message | Add-Member -Force -NotePropertyName workerBirth -NotePropertyValue $ticks
                if ($message.manager) {
                    $manager = Get-Process -Id ([int]$message.manager)
                    $message | Add-Member -Force -NotePropertyName managerBirth -NotePropertyValue ([string]$manager.StartTime.ToUniversalTime().Ticks)
                }
                if ($message.launcher) {
                    $launcher = Get-Process -Id ([int]$message.launcher)
                    $message | Add-Member -Force -NotePropertyName launcherBirth -NotePropertyValue ([string]$launcher.StartTime.ToUniversalTime().Ticks)
                }
                $plain = $message | ConvertTo-Json -Compress
            }
            $secret = ConvertTo-SecureString $plain -AsPlainText -Force
            try { $data = ConvertFrom-SecureString $secret } finally { $secret.Dispose() }
        }
        $temp = $File + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
        [IO.File]::WriteAllText($temp, $data, [Text.Encoding]::ASCII)
        if ([IO.File]::Exists($File)) { [IO.File]::Replace($temp, $File, [NullString]::Value) }
        else { [IO.File]::Move($temp, $File) }
    } finally {
        if ($owned) { $gate.ReleaseMutex() }
        $gate.Dispose()
    }
    exit 0
}
$secret = ConvertTo-SecureString ([IO.File]::ReadAllText($File))
try {
    $plain = [Net.NetworkCredential]::new('', $secret).Password
    $row = $plain | ConvertFrom-Json
    # Only a proven exit or different creation time means a stale record.
    # A WMI failure, transport timeout or unreadable descriptor is inconclusive.
    try { $worker = [Diagnostics.Process]::GetProcessById([int]$row.pid) }
    catch [ArgumentException] { exit 39 }
    $null = $worker.Handle
    if ($worker.ProcessName -ne 'codex' -or
        ($row.workerBirth -and $row.workerBirth -cne [string]$worker.StartTime.ToUniversalTime().Ticks)) { exit 39 }
    $listener = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort ([int]$row.port) -OwningProcess ([int]$row.pid)
    if (!$listener -or $worker.HasExited) { throw 'Unverified listener' }
    if ($Mode -eq 'retire') {
        # Recovery has no inherited ChildProcess. Keep the original process
        # handle pinned across the last identity checks and termination.
        $expected = [Console]::In.ReadToEnd() | ConvertFrom-Json
        if (!$row.instance -or !$row.workerBirth -or !$row.manager -or $row.launcher -or
            $row.instance -cne $expected.instance -or $row.pid -ne $expected.pid -or
            $row.workerBirth -cne $expected.workerBirth -or $row.manager -ne $expected.manager -or
            !(Test-SameProcess $row.manager $row.managerBirth) -or (Test-CurrentWindow $row)) { throw 'Worker changed' }
        $caller = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
        if ($caller.ParentProcessId -ne $row.manager) { throw 'Manager changed' }
        if (!$worker.HasExited) { $worker.Kill() }
        if (!$worker.WaitForExit(4000)) { throw 'Exit unconfirmed' }
        [Console]::Out.Write('released')
        return
    }
    if ($row.launcher -and $row.launcherBirth -cne [string](Get-Process -Id $row.launcher).StartTime.ToUniversalTime().Ticks) {
        throw 'Stale window'
    }
    if (!$row.launcher -and $row.instance -and $row.workerBirth) {
        if ($row.manager) {
            $missing = !(Test-SameProcess $row.manager $row.managerBirth)
        } else {
            # A 2.15.0 record predates managerBirth. Its original parent must
            # be positively gone before recovery is considered.
            $entry = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $row.pid)
            if (!$entry -or !$entry.ParentProcessId) { throw 'Unknown parent' }
            $parent = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $entry.ParentProcessId)
            $missing = !$parent -or $parent.CreationDate -gt $entry.CreationDate
        }
        $row | Add-Member -Force -NotePropertyName recoverable -NotePropertyValue ($missing -and !(Test-CurrentWindow $row))
        $plain = $row | ConvertTo-Json -Compress
    }
    [Console]::Out.Write($plain)
} finally { $secret.Dispose() }
