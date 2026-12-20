param([ValidateSet('read','write')][string]$Mode, [string]$File)
$ErrorActionPreference = 'Stop'
if ($Mode -eq 'write') {
    $plain = [Console]::In.ReadToEnd()
    $data = if ($plain) { ConvertFrom-SecureString (ConvertTo-SecureString $plain -AsPlainText -Force) } else { 'offline' }
    [IO.File]::WriteAllText($File, $data, [Text.Encoding]::ASCII)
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
