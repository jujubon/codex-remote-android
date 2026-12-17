param([string]$LifecycleDir, [string]$CompanionScript, [int]$ParentProcessId, [switch]$FunctionsOnly)
$ErrorActionPreference = 'Stop'

function Get-RecoveryProtocol([string]$Protocol, [string]$Health, [int]$UnhealthySeconds, [int]$SecondsSinceSwitch, [int]$SwitchCount = 0) {
    $grace = if ($Protocol -eq 'auto') { 90 } else { 45 }
    # Both transports can be unavailable. Give the running tunnel time to reconnect
    # rather than continuously replacing it during a sustained network outage.
    $cooldown = if ($SwitchCount -ge 4) { 300 } elseif ($SwitchCount -ge 2) { 180 } else { 90 }
    if ($Health -ne 'unhealthy' -or $UnhealthySeconds -lt $grace -or $SecondsSinceSwitch -lt $cooldown) { return }
    if ($SwitchCount -ge 2 -and $Protocol -in @('http2','quic') -and $SwitchCount % 3 -eq 2) { return 'auto' }
    if ($Protocol -eq 'http2') { return 'quic' }
    if ($Protocol -in @('quic','auto')) { return 'http2' }
}

function Read-LoopbackJson([int]$Port, [string]$Path) {
    $request = [Net.WebRequest]::Create("http://127.0.0.1:$Port$Path")
    $request.Proxy = $null
    $request.Timeout = 2500
    $request.ReadWriteTimeout = 2500
    $request.AllowAutoRedirect = $false
    try { $response = $request.GetResponse() }
    catch [Net.WebException] { $response = $_.Exception.Response }
    if (!$response) { return }
    try {
        $reader = [IO.StreamReader]::new($response.GetResponseStream())
        try { $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } catch { return }
    finally { $response.Dispose() }
}

function Get-ManagedTunnel($Config) {
    $match = foreach ($file in @('watch.previous.log', 'watch.log')) {
        Get-Content -LiteralPath (Join-Path $LifecycleDir $file) -ErrorAction SilentlyContinue |
            Select-String '^(\S+) Cloudflare tunnel launched \((\d+)\)\.' | Select-Object -Last 1
    }
    if (!$match) { return }
    $groups = @($match)[-1].Matches[0].Groups
    $owner = Get-Process -Id ([int]$groups[2].Value) -ErrorAction SilentlyContinue
    if (!$owner) { return }
    $loggedStart = [datetimeoffset]::Parse($groups[1].Value).UtcDateTime
    if ($owner.Path -ne $Config.tunnelExe -or [Math]::Abs(($owner.StartTime.ToUniversalTime() - $loggedStart).TotalSeconds) -gt 10) {
        $owner.Dispose()
        return
    }
    return $owner
}

function Switch-ManagedProtocol([string]$OriginalJson, [string]$Protocol, [string]$NextProtocol) {
    $mutex = [Threading.Mutex]::new($false, 'Local\CodexRemoteCompanionUpdate')
    $ownsMutex = $false
    try {
        try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
        if (!$ownsMutex -or [IO.File]::ReadAllText($settingsPath) -ne $OriginalJson) { return $false }
        if (Test-Path -LiteralPath $updatePath) {
            $update = Get-Content -LiteralPath $updatePath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($update.stage -in @('pending','downloading','switching')) { return $false }
        }
        $config = $OriginalJson | ConvertFrom-Json
        $config.protocol = $NextProtocol
        $temp = Join-Path $LifecycleDir ('tunnel-recovery-' + [guid]::NewGuid().ToString('N') + '.tmp')
        $backup = $temp + '.bak'
        try {
            [IO.File]::WriteAllText($temp, ($config | ConvertTo-Json -Depth 8))
            [IO.File]::Replace($temp, $settingsPath, $backup)
        } finally {
            if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
            if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup }
        }
        Add-Content -LiteralPath $recoveryLog -Value "$(Get-Date -Format o) Tunnel unready; selected $NextProtocol after $Protocol."
        return $true
    } finally {
        if ($ownsMutex) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

if ($FunctionsOnly) { return }
if (!$LifecycleDir -or !$CompanionScript -or $ParentProcessId -le 0) { exit 1 }
$settingsPath = Join-Path $LifecycleDir 'settings.json'
$updatePath = Join-Path $LifecycleDir 'update.json'
$recoveryLog = Join-Path $LifecycleDir 'tunnel-recovery.log'
$parent = Get-Process -Id $ParentProcessId -ErrorAction SilentlyContinue
if (!$parent) { exit }
$clock = [Diagnostics.Stopwatch]::StartNew()
$unhealthySince = $null
$lastSwitch = -90
$monitoredKey = ''
$metricsOwner = ''
$metricsPort = 0
$lastHealthy = ''
$healthySince = $null
$switchCount = 0

while (!$parent.HasExited) {
    try {
        $original = [IO.File]::ReadAllText($settingsPath)
        $config = $original | ConvertFrom-Json
        if (!$config.enabled -or $config.companion -ne $CompanionScript) { break }
        $key = "$($config.tunnelExe)|$($config.tokenFile)|$($config.protocol)"
        if ($monitoredKey -ne $key) {
            $monitoredKey = $key
            $metricsOwner = ''
            $metricsPort = 0
            $unhealthySince = $null
        }
        $elapsed = [int]$clock.Elapsed.TotalSeconds
        $hostStatus = Read-LoopbackJson 8787 '/health'
        $owner = Get-ManagedTunnel $config
        if ($owner -and $hostStatus.service -eq 'codex-mobile-remote') {
            $ready = $null
            $identity = "$($owner.Id)|$($owner.StartTime.Ticks)"
            if ($metricsOwner -ne $identity) {
                $metricsOwner = $identity
                $metricsPort = 0
                $unhealthySince = $null
                $healthySince = $null
                $lastHealthy = ''
            }
            if (!$metricsPort) {
                $ports = Get-NetTCPConnection -OwningProcess $owner.Id -State Listen -ErrorAction SilentlyContinue |
                    Where-Object LocalAddress -eq '127.0.0.1' | Select-Object -ExpandProperty LocalPort -Unique
                foreach ($port in $ports) {
                    $ready = Read-LoopbackJson $port '/ready'
                    if ($ready -and $ready.PSObject.Properties['readyConnections']) { $metricsPort = $port; break }
                }
            } else { $ready = Read-LoopbackJson $metricsPort '/ready' }
            if (!$ready -or !$ready.PSObject.Properties['readyConnections'] -or $null -eq $ready.readyConnections) {
                # A timeout reading metrics does not establish that all connections are down.
                $metricsPort = 0
                $healthySince = $null
                $unhealthySince = $null
            } elseif ($metricsPort -and $ready.readyConnections -gt 0) {
                if ($null -eq $healthySince) { $healthySince = $elapsed }
                if ($elapsed - $healthySince -ge 120) { $switchCount = 0 }
                if ($lastHealthy -ne $config.protocol) {
                    Add-Content -LiteralPath $recoveryLog -Value "$(Get-Date -Format o) Tunnel ready using $($config.protocol)."
                    $lastHealthy = $config.protocol
                }
                $unhealthySince = $null
            } elseif ($metricsPort -and $ready.readyConnections -eq 0) {
                $healthySince = $null
                $lastHealthy = ''
                if ($null -eq $unhealthySince) {
                    $unhealthySince = $elapsed
                    Add-Content -LiteralPath $recoveryLog -Value "$(Get-Date -Format o) No ready connections using $($config.protocol)."
                }
                $next = Get-RecoveryProtocol $config.protocol 'unhealthy' ($elapsed - $unhealthySince) ($elapsed - $lastSwitch) $switchCount
                if ($next -and !$parent.HasExited -and (Switch-ManagedProtocol $original $config.protocol $next)) {
                    $switchCount++
                    $lastSwitch = $elapsed
                    $unhealthySince = $null
                }
            } else { $unhealthySince = $null }
            $owner.Dispose()
        } else { $unhealthySince = $null; $healthySince = $null }
    } catch {
        $unhealthySince = $null
        $healthySince = $null
        # A transient read or a companion update must not trigger a protocol change.
    }
    Start-Sleep -Seconds 8
}
$parent.Dispose()
