$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../windows/Tunnel-Recovery.ps1') -FunctionsOnly

function Assert-RecoveryDecision($Actual, $Expected) {
    if ($Actual -ne $Expected) { throw "Expected '$Expected', got '$Actual'." }
}

Assert-RecoveryDecision (Get-RecoveryProtocol 'http2' 'healthy' 900 900) $null
Assert-RecoveryDecision (Get-RecoveryProtocol 'quic' 'unknown' 900 900) $null
Assert-RecoveryDecision (Get-RecoveryProtocol 'quic' 'unhealthy' 44 900) $null
Assert-RecoveryDecision (Get-RecoveryProtocol 'quic' 'unhealthy' 45 90) 'http2'
Assert-RecoveryDecision (Get-RecoveryProtocol 'http2' 'unhealthy' 45 90 1) 'quic'
Assert-RecoveryDecision (Get-RecoveryProtocol 'quic' 'unhealthy' 179 179 2) $null
Assert-RecoveryDecision (Get-RecoveryProtocol 'quic' 'unhealthy' 180 180 2) 'auto'
Assert-RecoveryDecision (Get-RecoveryProtocol 'auto' 'unhealthy' 89 350 3) $null
Assert-RecoveryDecision (Get-RecoveryProtocol 'http2' 'unhealthy' 299 299 4) $null
Assert-RecoveryDecision (Get-RecoveryProtocol 'http2' 'unhealthy' 300 300 4) 'quic'

# A synthetic continuous outage, using the watcher's eight-second polling interval.
$protocol = 'quic'
$lastSwitch = -90
$count = 0
$downSince = 0
for ($second = 0; $second -le 36 * 60; $second += 8) {
    $next = Get-RecoveryProtocol $protocol 'unhealthy' ($second - $downSince) ($second - $lastSwitch) $count
    if ($next) {
        $count++
        $protocol = $next
        $lastSwitch = $second
        $downSince = $second
    }
}
if ($count -gt 10 -or $count -lt 3) { throw "Unexpected switch count: $count" }
"36-minute synthetic outage: $count switches"
