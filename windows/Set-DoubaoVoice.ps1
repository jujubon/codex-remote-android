$ErrorActionPreference = 'Stop'
$stateDirectory = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote'
$destination = Join-Path $stateDirectory 'doubao-voice.dpapi'
$secret = Read-Host 'Enter the Doubao Voice API Key (input is hidden)' -AsSecureString
if (!$secret.Length) { Write-Host 'No key entered. Existing settings were kept.'; exit }
New-Item -ItemType Directory -Path $stateDirectory -Force | Out-Null
$temporary = Join-Path $stateDirectory ('doubao-voice.' + [Guid]::NewGuid().ToString('N') + '.tmp')
try {
    ConvertFrom-SecureString $secret | Set-Content -LiteralPath $temporary -Encoding ASCII
    if (Test-Path -LiteralPath $destination) { [IO.File]::Replace($temporary, $destination, $null) }
    else { [IO.File]::Move($temporary, $destination) }
    Write-Host 'Doubao Voice API Key saved for this Windows account. Restart the companion service to load it.'
} finally {
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
    $secret.Dispose()
}
