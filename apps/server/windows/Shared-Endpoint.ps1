param([ValidateSet('read','write')][string]$Mode, [string]$File)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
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
                $message | Add-Member -NotePropertyName workerBirth -NotePropertyValue ([string]$worker.StartTime.ToUniversalTime().Ticks)
                if ($message.launcher) {
                    $launcher = Get-Process -Id ([int]$message.launcher)
                    $message | Add-Member -NotePropertyName launcherBirth -NotePropertyValue ([string]$launcher.StartTime.ToUniversalTime().Ticks)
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
    $listener = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort ([int]$row.port) -OwningProcess ([int]$row.pid)
    $worker = Get-Process -Id ([int]$row.pid)
    if (!$listener -or $worker.ProcessName -ne 'codex' -or
        ($row.workerBirth -and $row.workerBirth -cne [string]$worker.StartTime.ToUniversalTime().Ticks)) { throw 'Stale endpoint' }
    if ($row.launcher -and $row.launcherBirth -cne [string](Get-Process -Id $row.launcher).StartTime.ToUniversalTime().Ticks) {
        throw 'Stale window'
    }
    [Console]::Out.Write($plain)
} finally { $secret.Dispose() }
