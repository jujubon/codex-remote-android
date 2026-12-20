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
            $data = 'offline'
        } else {
            $secret = ConvertTo-SecureString $plain -AsPlainText -Force
            try { $data = ConvertFrom-SecureString $secret } finally { $secret.Dispose() }
        }
        [IO.File]::WriteAllText($File, $data, [Text.Encoding]::ASCII)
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
    if (!$listener -or (Get-Process -Id ([int]$row.pid)).ProcessName -ne 'codex') { throw 'Stale endpoint' }
    [Console]::Out.Write($plain)
} finally { $secret.Dispose() }
