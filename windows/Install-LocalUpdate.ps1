# Run from an existing installation. Obtain the SHA256 from the official Release.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Archive,
    [Parameter(Mandatory=$true,ParameterSetName='Upgrade')][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$Sha256,
    [Parameter(Mandatory=$true,ParameterSetName='Rollback')][switch]$Rollback,
    [switch]$VerifyOnly
)
$ErrorActionPreference = 'Stop'
$package = Get-Item -LiteralPath $Archive
if ($package.PSIsContainer -or $package.Length -gt 150MB -or $package.Name -cnotmatch '^Codex-Remote-Windows-(\d{1,5}\.\d{1,5}\.\d{1,5})\.zip$') {
    throw 'Select an official Windows companion ZIP (150 MB maximum).'
}
$version = $Matches[1]
if ($Rollback) {
    if ($version -cne '2.19.0' -or $package.Length -ne 100055592) { throw 'Select the verified Windows 2.19.0 package.' }
    $Sha256 = 'ad678ec0b623eaf121290ec1d04298650a2d7b0b1866d75f3d5b9d5ceab353ed'
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
# Deny concurrent changes between hashing and extraction.
$lock = [IO.File]::Open($package.FullName, 'Open', 'Read', 'Read')
try {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = [BitConverter]::ToString($sha.ComputeHash($lock)).Replace('-', '') }
    finally { $sha.Dispose() }
    if ($digest -ne $Sha256) {
        throw 'The supplied release checksum does not match.'
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($package.FullName)
    try {
        $names = @{}
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName.Replace('\','/')
            if ($name -match '(^/|(^|/)\.\.?(/|$)|:)' -or $names.ContainsKey($name)) { throw 'Invalid archive entry.' }
            $names[$name] = $entry
        }
        foreach ($file in @('Start-CodexMobile.ps1','Update-Companion.ps1','apps/server/dist/index.js','apps/server/dist/config.js','python/python.exe')) {
            if (!$names[$file] -or !$names[$file].Length) { throw "Missing $file." }
        }
        $reader = [IO.StreamReader]::new($names['apps/server/dist/config.js'].Open())
        try {
            if (!$reader.ReadToEnd().Contains('HOST_VERSION = "' + $version + '"')) { throw 'Release version mismatch.' }
        } finally { $reader.Dispose() }
    } finally { $zip.Dispose() }
    if ($VerifyOnly) { Write-Output "Verified Windows $version."; return }

    $state = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote'
    $root = Join-Path $state 'DesktopLifecycle'
    $settings = Join-Path $root 'settings.json'
    $path = Join-Path $root 'update.json'
    function Read-UpdateSettings { Get-Content -LiteralPath $settings -Raw -Encoding UTF8 | ConvertFrom-Json }
    function Read-UpdateMarker {
        if (Test-Path -LiteralPath $path) { Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json }
    }
    $config = Read-UpdateSettings
    if (!$config.enabled -or !(Test-Path -LiteralPath $config.companion -PathType Leaf)) { throw 'Desktop lifecycle must be active.' }
    $target = if ($config.updateRoot) { $config.updateRoot } else { $root }
    if ($target -notmatch '^[a-z]:\\') { throw 'Expected a local update directory.' }
    $id = [guid]::NewGuid().ToString('N').Substring(0,8)
    $stage = Join-Path ([IO.Path]::GetFullPath($target)) "versions\Windows-$version-$id"
    # Confirm the local endpoint and the running service before reading the pairing credential.
    $address = '127.0.0.1'
    $activePath = Join-Path $state 'active-address.txt'
    if (Test-Path -LiteralPath $activePath) {
        $active = ([string](Get-Content -LiteralPath $activePath -TotalCount 1)).Trim()
        if ($active -ne $address -and $active -match '^(?:\d{1,3}\.){3}\d{1,3}$' -and
            (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $active)) { $address = $active }
    }
    $endpoint = "http://$($address):8787"
    $listener = Get-NetTCPConnection -LocalPort 8787 -State Listen | Where-Object LocalAddress -in @($address,'0.0.0.0','::') | Select-Object -First 1
    if (!$listener) { throw 'Start the installed companion first.' }
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
    if ($owner.Name -ne 'node.exe' -or $owner.CommandLine -notmatch 'dist[\\/]index\.js') { throw 'Unexpected local listener.' }
    $probe = [Net.HttpWebRequest]::Create("$endpoint/health")
    $probe.Proxy = $null
    $probe.AllowAutoRedirect = $false
    $probe.Timeout = 5000
    $probe.ReadWriteTimeout = 5000
    $response = $probe.GetResponse()
    try {
        $reader = [IO.StreamReader]::new($response.GetResponseStream())
        try { $health = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } finally { $response.Dispose() }
    if ($health.service -cne 'codex-mobile-remote' -or $health.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected companion.' }
    if ($Rollback) {
        if ($health.version -cne '2.20.0' -or $config.companion -ne (Join-Path $PSScriptRoot 'Start-CodexMobile.ps1')) {
            throw 'Open the task center of the active Windows 2.20.0 installation.'
        }
    } elseif ([version]$health.version -ge [version]$version) { throw 'Expected an older local companion.' }
    $secret = Get-Content -LiteralPath (Join-Path $state 'pairing.dpapi') | ConvertTo-SecureString
    $mutex = [Threading.Mutex]::new($false, 'Local\CodexRemoteCompanionUpdate')
    $owned = $false
    try {
        try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
        if (!$owned -or (Read-UpdateMarker).stage -in @('pending','downloading','switching')) { throw 'An update is already in progress.' }
        if (Test-Path -LiteralPath $stage) { throw 'Staging directory already exists.' }
        $current = Read-UpdateSettings
        if (!$current.enabled -or $config.companion -ne $current.companion -or $current.updateRoot -ne $config.updateRoot) {
            throw 'Desktop lifecycle settings changed.'
        }
        $pending = @{version=$version;stage='switching';previousCompanion=$config.companion;nextCompanion=(Join-Path $stage 'Start-CodexMobile.ps1')}
        $temp = "$path.$id.tmp"
        # Same busy check, version gate and dispatch pause as phone-initiated updates.
        $operation = if ($Rollback) { 'rollback' } else { 'start' }
        $request = [Net.HttpWebRequest]::Create("$endpoint/api/device/update/$operation")
        $request.Proxy = $null
        $request.AllowAutoRedirect = $false
        $request.Timeout = if ($Rollback) { 25000 } else { 6000 }
        $request.Method = 'POST'
        $request.ContentType = 'application/json'
        $request.Headers['Authorization'] = 'Bearer ' + [Net.NetworkCredential]::new('', $secret).Password
        $payload = @{version=$version}
        if ($Rollback) { $payload.from='2.20.0'; $payload.confirm=$true }
        $body = [Text.Encoding]::UTF8.GetBytes(($payload|ConvertTo-Json -Compress))
        $request.ContentLength = $body.Length
        $writer = $request.GetRequestStream()
        try { $writer.Write($body,0,$body.Length) } finally { $writer.Dispose() }
        try { $response = $request.GetResponse() } catch [Net.WebException] {
            if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 409) { throw 'Update declined. Check running work and installed version.' }
            throw 'Cannot request an update from the paired local companion.'
        }
        try {
            if ([int]$response.StatusCode -ne 202) { throw 'The service did not accept the update.' }
            if ($Rollback) {
                $reader = [IO.StreamReader]::new($response.GetResponseStream())
                try { $accepted = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
            }
        } finally { $response.Dispose() }
        $marker = Read-UpdateMarker
        if ($marker.stage -ne 'pending' -or $marker.version -ne $version) { throw 'Update request changed.' }
        if ($Rollback) {
            if ($marker.rollbackFrom -cne '2.20.0' -or $marker.attemptId -cnotmatch '^[a-f0-9]{32}$' -or
                $marker.attemptId -cne $accepted.attemptId) { throw 'Rollback request changed.' }
            $pending.attemptId = $marker.attemptId
            $pending.rollbackFrom = $marker.rollbackFrom
            # Claim precisely this request. A concurrent cancellation wins if it moved the gate first.
            $gate = "$path.$($marker.attemptId)"
            [IO.File]::Move($gate, "$gate.install")
        }
        try {
            # Keep the persisted path conventional. Deep SDK files may exceed
            # MAX_PATH even when the verified local installation root is short.
            [IO.Compression.ZipFile]::ExtractToDirectory($package.FullName,('\\?\' + [IO.Path]::GetFullPath($stage)))
            [IO.File]::WriteAllText($temp,($pending | ConvertTo-Json -Compress))
            [IO.File]::Replace($temp,$path,"$path.$id.bak")
        } catch {
            $failed = @{version=$version;stage='failed';failure='extract'}
            [IO.File]::WriteAllText($temp,($failed | ConvertTo-Json -Compress))
            [IO.File]::Replace($temp,$path,"$path.$id.bak")
            if ($Rollback) { [IO.File]::Delete("$gate.install") }
            throw
        }
        Write-Output "Verified and staged Windows $version. Desktop lifecycle will activate it and check health."
    } finally {
        if ($owned) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
        $secret.Dispose()
    }
} finally { $lock.Dispose() }
