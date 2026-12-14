param([switch]$Background, [switch]$EnableAutostart, [switch]$DisableAutostart, [switch]$Vpn, [switch]$Tunnel, [switch]$EnableTrustedLan)
$ErrorActionPreference = 'Stop'
$stateDir = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote'
New-Item -ItemType Directory -Force $stateDir | Out-Null
if ($EnableTrustedLan) {
    $adapters = @(Get-NetIPConfiguration | Where-Object {
        $_.NetAdapter.HardwareInterface -and $_.NetAdapter.Status -eq 'Up' -and $_.IPv4DefaultGateway -and
        ($_.IPv4Address.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)')
    })
    if ($adapters.Count -ne 1) { throw 'Connect the PC to one trusted LAN with a private IPv4 address, then run this again.' }
    $adapter = $adapters[0].InterfaceAlias
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        foreach ($protocol in @('TCP', 'UDP')) {
            $rule = @{
                Name = "CodexRemote.TrustedLan.$protocol"
                Direction = 'Inbound'; Action = 'Allow'; Enabled = 'True'
                Profile = 'Private'; InterfaceAlias = $adapter
                RemoteAddress = 'LocalSubnet'; Protocol = $protocol; LocalPort = 18788
            }
            if (Get-NetFirewallRule -Name $rule.Name -ErrorAction SilentlyContinue) {
                Set-NetFirewallRule @rule | Out-Null
            } else {
                New-NetFirewallRule @rule -DisplayName "Codex Remote trusted LAN ($protocol)" | Out-Null
            }
        }
    } else {
        Write-Host 'If Windows Firewall blocks discovery, run this file as administrator on your trusted Private network.'
    }
    Set-Content -LiteralPath (Join-Path $stateDir 'lan-interface.txt') -Value $adapter -Encoding UTF8
    Write-Host "Trusted LAN adapter: $adapter"
    Write-Host 'Restart the Codex Remote host. Paired phones on the same LAN can then discover the PC.'
    return
}
if ($EnableAutostart -or $DisableAutostart) {
    & (Join-Path $PSScriptRoot 'Set-DesktopLifecycle.ps1') -Disable:$DisableAutostart
    return
}
function Resolve-CompanionNode {
    # AppX can report NotAvailable even while the packaged Node is usable.
    # Probe registered local packages only, before falling back to PATH.
    $packages = Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue |
        Where-Object { $_.InstallLocation -and $_.Status -in @('Ok', 'NotAvailable') } |
        Sort-Object @{Expression = { $_.Status -eq 'Ok' }; Descending = $true}, @{Expression = { [version]$_.Version }; Descending = $true}
    foreach ($package in $packages) {
        if ($package.Status -ne 'Ok' -and $package.PublisherId -ne '3k8sg7r9htsxt') { continue }
        $candidate = Join-Path $package.InstallLocation 'dependencies\node\bin\node.exe'
        if (!(Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        try {
            $versionText = & $candidate --version 2>$null
            if ($LASTEXITCODE -eq 0 -and $versionText -match '^v\d+\.\d+\.\d+$') { return $candidate }
        } catch { continue }
    }
    return (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
}
function Test-CompanionLanAccess([string]$NodePath, [string]$StateDirectory) {
    # Read-only preflight for unattended tunnel starts. A new packaged Node
    # has a new path, so an older executable's firewall rules do not apply.
    try {
        $adapter = (Get-Content -LiteralPath (Join-Path $StateDirectory 'lan-interface.txt') -Raw -ErrorAction Stop).Trim()
        if (!$adapter) { return $false }
        $profiles = @(Get-NetConnectionProfile -ErrorAction Stop | Where-Object { $_.InterfaceAlias -eq $adapter })
        if ($profiles.Count -ne 1) { return $false }
        $network = [string]$profiles[0].NetworkCategory
        if ($network -eq 'DomainAuthenticated') { $network = 'Domain' }
        if ($network -notin @('Private', 'Public', 'Domain')) { return $false }
        $rules = @(Get-NetFirewallApplicationFilter -PolicyStore ActiveStore -Program $NodePath -ErrorAction SilentlyContinue |
            Where-Object { $_.Program -eq $NodePath } | Get-NetFirewallRule -ErrorAction Stop)
        if ($network -eq 'Private') {
            $rules += @(Get-NetFirewallRule -PolicyStore ActiveStore -Name 'CodexRemote.TrustedLan.*' -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -in @('CodexRemote.TrustedLan.TCP','CodexRemote.TrustedLan.UDP') })
        }
        $allowed = @{}
        foreach ($rule in $rules) {
            if ($rule.Enabled -ne 'True' -or $rule.Direction -ne 'Inbound') { continue }
            $scope = ([string]$rule.Profile) -split ',\s*'
            if ('Any' -notin $scope -and $network -notin $scope) { continue }
            $interfaces = @((Get-NetFirewallInterfaceFilter -AssociatedNetFirewallRule $rule -ErrorAction Stop).InterfaceAlias)
            if ('Any' -notin $interfaces -and $adapter -notin $interfaces) { continue }
            $port = Get-NetFirewallPortFilter -AssociatedNetFirewallRule $rule -ErrorAction Stop
            if ('Any' -notin $port.LocalPort -and '18788' -notin $port.LocalPort) { continue }
            if ($rule.Action -eq 'Block') { return $false }
            if ($rule.Action -eq 'Allow') { $allowed[[string]$port.Protocol] = $true }
        }
        return ($allowed['TCP'] -and $allowed['UDP'])
    } catch { return $false }
}
function Resolve-CompanionRuntime {
    $nodePath = Resolve-CompanionNode
    $desktop = Get-AppxPackage 'OpenAI.Codex' | Where-Object { $_.Status -eq 'Ok' } | Sort-Object Version -Descending | Select-Object -First 1
    $env:CMR_CODEX_DESKTOP_VERSION = if ($desktop) { $desktop.Version.ToString() } else { '' }
    $env:CMR_CODEX_DESKTOP_APP_ID = if ($desktop.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0') {
        $desktop.PackageFamilyName + '!App'
    } else { '' }
    $desktopBin = if ($desktop) { Join-Path $desktop.InstallLocation 'app\resources\codex.exe' }
    $env:CODEX_BIN = if ($desktopBin -and (Test-Path -LiteralPath $desktopBin)) { $desktopBin } else { (Get-Command codex.exe -ErrorAction SilentlyContinue).Source }
    if (!$env:CODEX_BIN) { $env:CODEX_BIN = "$env:LOCALAPPDATA\Programs\OpenAI\Codex\bin\codex.exe" }
    if (!(Test-Path -LiteralPath $env:CODEX_BIN) -and !$Background) { throw 'Install Codex Desktop first.' }
    $env:CMR_STORE_LOOKUP = if (!(Test-Path -LiteralPath $env:CODEX_BIN)) { '1' } else { '0' }
    return $nodePath
}
$env:CODEX_HOME = Join-Path $env:USERPROFILE '.codex'
$env:CMR_PYTHON = Join-Path $PSScriptRoot 'python\python.exe'
if (!(Test-Path -LiteralPath $env:CMR_PYTHON)) { $env:CMR_PYTHON = (Get-Command python.exe).Source }
$env:CMR_STATE_DIRECTORY = $stateDir
$env:CMR_PHONE_READER_SCRIPT = Join-Path $PSScriptRoot 'Phone-Reading-Window.ps1'
if (!$env:CMR_PHONE_DROP_DIR) {
    $desktopDirectory = [Environment]::GetFolderPath('DesktopDirectory')
    if ($desktopDirectory) { $env:CMR_PHONE_DROP_DIR = Join-Path $desktopDirectory 'PhoneDrop' }
}
$env:CMR_DESKTOP_ONLY = '1'
$env:CMR_PORT = '8787'
$env:CMR_SERVER_ID = $env:COMPUTERNAME + '-codex-desktop'
$tokenPath = Join-Path $stateDir 'pairing.dpapi'
$entry = Join-Path $PSScriptRoot 'apps\server\dist\index.js'
if (!(Test-Path -LiteralPath $entry)) { throw 'Extract the entire Windows ZIP before starting.' }
$lock = New-Object Threading.Mutex($false, 'Local\CodexMobileRemoteHost')
$ownsLock = $false
$recovery = $null
try {
    try { $ownsLock = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsLock = $true }
    if (!(Test-Path -LiteralPath $tokenPath)) {
        if (!$ownsLock) { throw 'The host is starting. Open this file again in a moment.' }
        $bytes = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $secret = ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force
        ConvertFrom-SecureString $secret | Set-Content -LiteralPath $tokenPath
    }
    $secure = Get-Content -LiteralPath $tokenPath | ConvertTo-SecureString
    $env:CMR_TOKEN = [Net.NetworkCredential]::new('', $secure).Password
    $savedIP = Join-Path $stateDir 'vpn-address.txt'
    $activeIP = Join-Path $stateDir 'active-address.txt'
    if (!$ownsLock) {
        if (Test-Path $activeIP) { Write-Host "Running address http://$(Get-Content -LiteralPath $activeIP -TotalCount 1):8787" }
        if (!$Background) { Write-Host "Pairing token  $($env:CMR_TOKEN)" }
        Write-Host 'Close the running host before changing network modes.'
        return
    }
    $vpnAddress = ''
    if ($Tunnel) {
        $vpnAddress = '127.0.0.1'
        Set-Content -LiteralPath $savedIP -Value $vpnAddress
    } elseif ($Vpn) {
        $ips = @(Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred | Where-Object {
            $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)'
        })
        $ips | Select-Object InterfaceAlias,IPAddress | Format-Table | Out-Host
        $vpnAddress = (Read-Host 'Enter the virtual IP shown for this PC in your VPN client').Trim()
        if ($vpnAddress -notin $ips.IPAddress) { throw 'Connect the VPN first and enter its assigned private IPv4 address.' }
        Set-Content -LiteralPath $savedIP -Value $vpnAddress
    } elseif ($Background -and (Test-Path $savedIP)) {
        $vpnAddress = Get-Content -LiteralPath $savedIP -TotalCount 1
    } elseif (Test-Path $savedIP) { Remove-Item -LiteralPath $savedIP }
    try {
        $adminKeyPath = Join-Path $stateDir 'device-admin.dpapi'
        if (!(Test-Path -LiteralPath $adminKeyPath)) {
            $deviceKeyBytes = New-Object byte[] 32
            $deviceKeyRng = [Security.Cryptography.RandomNumberGenerator]::Create()
            try { $deviceKeyRng.GetBytes($deviceKeyBytes) } finally { $deviceKeyRng.Dispose() }
            $adminSecret = ConvertTo-SecureString ([Convert]::ToBase64String($deviceKeyBytes)) -AsPlainText -Force
            ConvertFrom-SecureString $adminSecret | Set-Content -LiteralPath $adminKeyPath
        }
        $adminSecret = Get-Content -LiteralPath $adminKeyPath | ConvertTo-SecureString
        $env:CMR_DEVICE_ADMIN_KEY = [Net.NetworkCredential]::new('', $adminSecret).Password
    } catch {
        Write-Warning 'Local device pairing is unavailable.'
    }
    if ($Background -and $Tunnel -and $env:CMR_LIFECYCLE_UPDATES -eq '1') {
        $recoveryPath = Join-Path $PSScriptRoot 'Tunnel-Recovery.ps1'
        $lifecycleDir = Join-Path $stateDir 'DesktopLifecycle'
        if (Test-Path -LiteralPath $recoveryPath -PathType Leaf) {
            $start = [Diagnostics.ProcessStartInfo]::new("$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe")
            $start.UseShellExecute = $false
            $start.CreateNoWindow = $true
            $start.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$recoveryPath`" -LifecycleDir `"$lifecycleDir`" -CompanionScript `"$PSCommandPath`" -ParentProcessId $PID"
            $start.EnvironmentVariables.Remove('CMR_TOKEN')
            $start.EnvironmentVariables.Remove('CMR_DEVICE_ADMIN_KEY')
            try { $recovery = [Diagnostics.Process]::Start($start) }
            catch { Write-Warning 'Automatic tunnel recovery could not start.' }
        }
    }
    $shown = ''
    do {
        $lanIP = Get-NetIPConfiguration | Where-Object { $_.NetAdapter.Status -eq 'Up' -and $_.NetAdapter.HardwareInterface -and $_.IPv4DefaultGateway } |
            ForEach-Object { $_.IPv4Address.IPAddress } | Where-Object { $_ -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' } | Select-Object -First 1
        $env:CMR_HOST = if ($lanIP) { $lanIP } else { '127.0.0.1' }
        if ($vpnAddress) {
            if (!(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $vpnAddress -AddressState Preferred -ErrorAction SilentlyContinue)) {
                if (!$Background) { throw 'VPN address is offline.' }
                Start-Sleep -Seconds 5
                continue
            }
            $env:CMR_HOST = $vpnAddress
        }
        Set-Content -LiteralPath $activeIP -Value $env:CMR_HOST
        if (!$Background -and $shown -ne $env:CMR_HOST) {
            if ($Tunnel) { Write-Host 'Tunnel origin  http://127.0.0.1:8787 (on this PC). Use the public HTTPS address in the phone app.' }
            else { Write-Host "App address    http://$($env:CMR_HOST):8787" }
            Write-Host "Pairing token  $($env:CMR_TOKEN)"
            if (!$lanIP -and !$vpnAddress) { Write-Host 'Connect the computer to a private LAN to pair over Wi-Fi.' }
            $shown = $env:CMR_HOST
        }
        if ($Background -and !$lanIP -and !$vpnAddress) { Start-Sleep -Seconds 5; continue }
        $nodePath = Resolve-CompanionRuntime
        if ($Background -and $Tunnel) {
            $env:CMR_SKIP_LAN_LISTENER = if (Test-CompanionLanAccess $nodePath $stateDir) { '0' } else { '1' }
        }
        & $nodePath $entry
        if (!$Background) { break }
        Start-Sleep -Seconds 5
    } while ($Background)
} finally {
    if ($recovery) {
        try { if (!$recovery.HasExited) { $recovery.Kill() } }
        catch [InvalidOperationException] { }
        finally { $recovery.Dispose() }
    }
    if ($ownsLock) { $lock.ReleaseMutex() }
    $lock.Dispose()
    Remove-Item Env:\CMR_TOKEN -ErrorAction SilentlyContinue
    Remove-Item Env:\CMR_DEVICE_ADMIN_KEY -ErrorAction SilentlyContinue
}
