# RoveDock update gate v1
# RoveDock rollback 2.22.5 to 2.22.4
$ErrorActionPreference = 'Stop'
$stateDir = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote'
$root = Join-Path $stateDir 'DesktopLifecycle'
$configPath = Join-Path $root 'settings.json'
$updatePath = Join-Path $root 'update.json'
$repository = 'jujubon/codex-remote-android'
$archive = $null
$marker = $null
$gate = $null
$failureStage = 'metadata'

function Read-Json([string]$Path) {
    Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Get-UpdateRoot($Config) {
    if (!$Config.updateRoot) { return $root }
    if ($Config.updateRoot -isnot [string] -or $Config.updateRoot -notmatch '^[A-Za-z]:\\') {
        throw 'The Windows update folder must be an absolute local path.'
    }
    return [IO.Path]::GetFullPath($Config.updateRoot)
}

function Save-Json([string]$Path, $Value) {
    $temp = "$Path.$PID.tmp"
    $backup = "$Path.$PID.bak"
    try {
        $Value | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath $temp -Encoding UTF8
        [IO.File]::Replace($temp, $Path, $backup)
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
        if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup }
    }
}

# Only this updater owns the lifecycle mutex. The HTTP service cancels by
# renaming the same unique file that we claim before beginning installation.
# FileShare.Read prevents cancellation in the middle of a marker replacement.
function Save-Progress($Update) {
    if (!$gate) { Save-Json $updatePath $Update; return }
    $hold = [IO.File]::Open($gate, 'Open', 'Read', 'Read')
    try { Save-Json $updatePath $Update } finally { $hold.Dispose() }
}

function Assert-DownloadOpen {
    if ($gate -and ![IO.File]::Exists($gate)) { throw [OperationCanceledException]::new() }
}

function Enter-Installation {
    if (!$gate) { return $true }
    if ([IO.File]::Exists("$gate.install")) { return $true }
    if (![IO.File]::Exists($gate)) { return $false }
    try { [IO.File]::Move($gate,"$gate.install"); return $true }
    catch [IO.FileNotFoundException] { return $false }
}

function Complete-Update($Result) {
    Save-Json $updatePath $Result
    # A leftover gate is unique to this attempt. Cleanup errors must never
    # roll back a completed installation or overwrite a later request.
    if ($gate) { try { [IO.File]::Delete("$gate.install") } catch {} }
}

function Restore-Companion($Update) {
    if (!$Update.nextCompanion -or !$Update.previousCompanion) { return }
    $config = Read-Json $configPath
    if ($config.companion -eq $Update.nextCompanion) {
        $config.companion = $Update.previousCompanion
        Save-Json $configPath $config
    }
}

function Read-Health([string]$Address) {
    $request = [Net.HttpWebRequest]::Create("http://${Address}:8787/health")
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 1800
    $request.ReadWriteTimeout = 1800
    $response = $null
    try {
        try { $response = $request.GetResponse() } catch [Net.WebException] {
            $response = $_.Exception.Response
            if (!$response -or [int]$response.StatusCode -ne 503) { return }
        }
        $reader = [IO.StreamReader]::new($response.GetResponseStream())
        try { $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } finally {
        if ($response) { $response.Dispose() }
    }
}

function Expand-CompanionArchive([string]$Path, [string]$Destination) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $localPath = [IO.Path]::GetFullPath($Destination)
    if ($localPath -notmatch '^[a-z]:\\') { throw 'Expected a local installation path.' }
    [IO.Compression.ZipFile]::ExtractToDirectory($Path, ('\\?\' + $localPath))
}

function Save-ReleaseDownload([uri]$Uri, [long]$ExpectedBytes, $Update, [switch]$Metadata) {
    $allowedHosts = @('github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com')
    $clock = [Diagnostics.Stopwatch]::StartNew()
    for ($redirect = 0; $redirect -le 4; $redirect++) {
        Assert-DownloadOpen
        if ($Uri.Scheme -ne 'https' -or !$Uri.IsDefaultPort -or $Uri.UserInfo -or $Uri.Host -notin $allowedHosts) {
            throw 'The release download URL is invalid.'
        }
        $request = [Net.HttpWebRequest]::Create($Uri)
        $request.AllowAutoRedirect = $false
        $request.UserAgent = 'Codex-Remote-Updater'
        $request.Timeout = 20000
        $request.ReadWriteTimeout = 20000
        $response = $request.GetResponse()
        try {
            $status = [int]$response.StatusCode
            if ($status -ge 300 -and $status -lt 400 -and $response.Headers['Location']) {
                $Uri = [uri]::new($Uri, $response.Headers['Location'])
                continue
            }
            if ($Metadata) {
                if ($status -ne 200 -or $response.ContentLength -lt 1 -or $response.ContentLength -gt 65536) {
                    throw 'Invalid release manifest size.'
                }
                $reader = [IO.StreamReader]::new($response.GetResponseStream(), [Text.Encoding]::UTF8)
                try { return ($reader.ReadToEnd() | ConvertFrom-Json) } finally { $reader.Dispose() }
            }
            if ($status -ne 200 -or ($response.ContentLength -ge 0 -and $response.ContentLength -ne $ExpectedBytes)) {
                throw 'The release download size is invalid.'
            }
            $Update.downloadedBytes = 0
            $Update.totalBytes = $ExpectedBytes
            Save-Progress $Update
            $inputStream = $response.GetResponseStream()
            $outputStream = [IO.File]::Create($archive)
            try {
                $buffer = New-Object byte[] 65536
                $nextReport = 0
                while (($count = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                    $bytes = $Update.downloadedBytes + $count
                    if ($bytes -gt $ExpectedBytes -or $clock.Elapsed.TotalSeconds -gt 180) {
                        throw 'The release download exceeded the size or time limit.'
                    }
                    $outputStream.Write($buffer, 0, $count)
                    $Update.downloadedBytes = $bytes
                    if ($clock.ElapsedMilliseconds -ge $nextReport) {
                        Save-Progress $Update
                        $nextReport = $clock.ElapsedMilliseconds + 350
                    }
                }
            } finally {
                $outputStream.Dispose()
                $inputStream.Dispose()
            }
            if ($Update.downloadedBytes -ne $ExpectedBytes) { throw 'The release download was incomplete.' }
            Save-Progress $Update
            return
        } finally {
            $response.Dispose()
        }
    }
    throw 'Too many release download redirects.'
}

$mutex = [Threading.Mutex]::new($false, 'Local\CodexRemoteCompanionUpdate')
$owned = $false
try {
    try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (!$owned) { return }
    $marker = Read-Json $updatePath
    if ($marker.stage -notin @('pending', 'downloading', 'switching')) { return }
    if ($null -ne $marker.attemptId) {
        if ($marker.attemptId -isnot [string] -or $marker.attemptId -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid update attempt.' }
        $gate = "$updatePath.$($marker.attemptId)"
        # If the last worker stopped after taking the gate, only a persisted
        # switching marker has enough information to resume installation.
        if ($marker.stage -ne 'switching' -and [IO.File]::Exists("$gate.install")) {
            throw 'The previous installation was interrupted.'
        }
        if ($marker.stage -eq 'switching' -and !(Enter-Installation)) { return }
        if ($marker.stage -ne 'switching') { Assert-DownloadOpen }
    }
    if ($marker.version -cnotmatch '^\d{1,5}\.\d{1,5}\.\d{1,5}$') { throw 'Invalid version.' }
    if ($marker.stage -ne 'switching') {
        $expectedCompanion = Join-Path $PSScriptRoot 'Start-CodexMobile.ps1'
        $config = Read-Json $configPath
        if (!$config.enabled -or $config.companion -ne $expectedCompanion) {
            throw 'The Windows lifecycle settings changed before download.'
        }
        $updateRoot = Get-UpdateRoot $config
        $versions = Join-Path $updateRoot 'versions'
        New-Item -ItemType Directory -Path $versions -Force | Out-Null
        $archive = Join-Path $updateRoot "update-$PID.zip"
        $marker.stage = 'downloading'
        $marker | Add-Member -NotePropertyName downloadedBytes -NotePropertyValue 0 -Force
        $marker | Add-Member -NotePropertyName totalBytes -NotePropertyValue $null -Force
        Save-Progress $marker
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $tag = "v$($marker.version)"
        $name = "Codex-Remote-Windows-$($marker.version).zip"
        if ($null -ne $marker.rollbackFrom) {
            $source = Join-Path $PSScriptRoot 'apps\server\dist\config.js'
            if (!$gate -or $marker.rollbackFrom -cne '2.22.5' -or $marker.version -cne '2.22.4' -or
                !(Select-String -LiteralPath $source -SimpleMatch 'HOST_VERSION = "2.22.5"' -Quiet)) {
                throw 'Unexpected rollback request.'
            }
            # Previous verified Windows asset. Never accept a URL, hash or size from the client.
            $asset = @{ size = 100066653; digest = 'sha256:9ecba83630bfe8f209aca204624ae9ea38dcc4225ca3f6c8d86929bad47d7ea0' }
        } else {
            $api = "https://api.github.com/repos/$repository/releases/latest"
            try {
                $release = Invoke-RestMethod -Uri $api -MaximumRedirection 0 -TimeoutSec 12 -UserAgent 'Codex-Remote-Updater'
            } catch {
                Assert-DownloadOpen
                $release = Save-ReleaseDownload -Uri "https://github.com/$repository/releases/latest/download/RoveDock-release.json" -Metadata
            }
            if ($release.tag_name -cne $tag -or $release.draft -or $release.prerelease) { throw 'Requested version is not the latest release.' }
            $assets = @($release.assets | Where-Object { $_.name -ceq $name -and $_.state -eq 'uploaded' })
            if ($assets.Count -ne 1 -or $assets[0].digest -notmatch '^sha256:[0-9a-f]{64}$' -or
                $assets[0].size -le 0 -or $assets[0].size -gt 150MB) { throw 'Update asset metadata is invalid.' }
            $asset = $assets[0]
        }
        $url = "https://github.com/$repository/releases/download/$tag/$name"
        $failureStage = 'download'
        try {
            Save-ReleaseDownload -Uri $url -ExpectedBytes $asset.size -Update $marker
        } catch [Net.WebException], [IO.IOException] {
            Assert-DownloadOpen
            Start-Sleep -Seconds 2
            Save-ReleaseDownload -Uri $url -ExpectedBytes $asset.size -Update $marker
        }
        Assert-DownloadOpen
        $failureStage = 'integrity'
        # PowerShell 5 workers may not have the script-based Get-FileHash command.
        # Keep the same file locked against replacement through verification and extraction.
        $fileLock = [IO.File]::Open($archive, 'Open', 'Read', 'Read')
        try {
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $digest = [BitConverter]::ToString($sha.ComputeHash($fileLock)).Replace('-', '') }
            finally { $sha.Dispose() }
            if ($fileLock.Length -ne $asset.size -or $digest -ne $asset.digest.Substring(7)) {
                throw 'The release checksum did not match.'
            }
            if (!(Enter-Installation)) { return }
            $failureStage = 'extract'
            $stageDir = Join-Path $versions ("Windows-$($marker.version)-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
            New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
            Expand-CompanionArchive $archive $stageDir
        } finally { $fileLock.Dispose() }
        foreach ($file in @('Start-CodexMobile.ps1', 'Update-Companion.ps1', 'apps\server\dist\index.js', 'apps\server\dist\config.js', 'python\python.exe')) {
            if (!(Test-Path -LiteralPath (Join-Path $stageDir $file) -PathType Leaf)) { throw "Missing $file." }
        }
        $versionFile = Join-Path $stageDir 'apps\server\dist\config.js'
        if (!(Select-String -LiteralPath $versionFile -SimpleMatch "HOST_VERSION = `"$($marker.version)`"" -Quiet)) {
            throw 'The package version does not match.'
        }
        $config = Read-Json $configPath
        if (!$config.enabled -or $config.companion -ne $expectedCompanion -or (Get-UpdateRoot $config) -ne $updateRoot) {
            throw 'The Windows lifecycle settings changed during download.'
        }
        $marker | Add-Member -NotePropertyName previousCompanion -NotePropertyValue $config.companion -Force
        $marker | Add-Member -NotePropertyName nextCompanion -NotePropertyValue (Join-Path $stageDir 'Start-CodexMobile.ps1') -Force
        $marker.stage = 'switching'
        Save-Json $updatePath $marker
    }

    $failureStage = 'activation'
    $config = Read-Json $configPath
    if (!$config.enabled -or $config.companion -notin @($marker.previousCompanion, $marker.nextCompanion)) {
        throw 'The Windows lifecycle settings changed before activation.'
    }
    if ($config.companion -ne $marker.nextCompanion) {
        if (!(Test-Path -LiteralPath $marker.nextCompanion -PathType Leaf)) { throw 'The staged companion is missing.' }
        $config.companion = $marker.nextCompanion
        Save-Json $configPath $config
    }
    $deadline = [datetime]::UtcNow.AddSeconds(50)
    do {
        Start-Sleep -Seconds 2
        $addresses = @('127.0.0.1')
        $activeAddress = Join-Path $stateDir 'active-address.txt'
        if (Test-Path -LiteralPath $activeAddress) {
            $ip = ([string](Get-Content -LiteralPath $activeAddress -TotalCount 1)).Trim()
            if ($ip -match '^(?:\d{1,3}\.){3}\d{1,3}$') { $addresses += $ip }
        }
        foreach ($address in ($addresses | Select-Object -Unique)) {
            $health = Read-Health $address
            if ($health.service -eq 'codex-mobile-remote' -and $health.version -ceq $marker.version) {
                Complete-Update @{ version = $marker.version; stage = 'completed' }
                return
            }
        }
    } while ([datetime]::UtcNow -lt $deadline)
    throw 'The updated companion did not respond.'
} catch {
    if ($marker -and $marker.stage -in @('pending', 'downloading', 'switching')) {
        # A cancelled worker may still have been blocked in network I/O while
        # another request started. It must not write success, failure or logs.
        if (!(Enter-Installation)) { return }
        $failure = $_.Exception.GetType().Name
        Restore-Companion $marker
        Complete-Update @{ version = $marker.version; stage = 'failed'; failure = $failureStage }
        Add-Content -LiteralPath (Join-Path $root 'watch.log') -Value "$(Get-Date -Format o) Companion update failed. $failureStage ($failure)"
    } else { throw }
} finally {
    try {
        if ($archive -and (Test-Path -LiteralPath $archive)) { Remove-Item -LiteralPath $archive }
    } finally {
        if ($owned) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}
