$ErrorActionPreference = 'Stop'
$desktop = Get-AppxPackage 'OpenAI.Codex' | Where-Object { $_.Status -eq 'Ok' -and $_.PublisherId -eq '2p2nqsd0c76g0' } | Sort-Object Version -Descending | Select-Object -First 1
if (!$desktop) { throw 'Install the Windows Codex desktop app first.' }
$image = Join-Path $desktop.InstallLocation 'app\ChatGPT.exe'
$bin = Join-Path $desktop.InstallLocation 'app\resources\codex.exe'
if (!(Test-Path -LiteralPath $image) -or !(Test-Path -LiteralPath $bin)) { throw 'Unsupported desktop installation. Start Codex normally.' }
if (Get-Process -Name ChatGPT -ErrorAction SilentlyContinue) {
    throw 'Codex is already open. Leave it running until work finishes. Then exit it normally and try this shortcut again.'
}
if ($env:CODEX_APP_SERVER_FORCE_CLI -eq '1' -or $env:CODEX_APP_SERVER_WS_URL) { throw 'Existing Codex transport override detected. Start Codex normally.' }
$state = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote'
if (!(Test-Path -LiteralPath $state)) { throw 'Start the companion at least once before sharing.' }
$runtime = Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' | Where-Object { $_.PublisherId -eq '3k8sg7r9htsxt' } | Sort-Object { [version]$_.Version } -Descending |
    ForEach-Object { if ($_.InstallLocation) { Join-Path $_.InstallLocation 'dependencies\node\bin\node.exe' } } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$runtime) { $runtime = (Get-Command node.exe -CommandType Application).Source }
$entry = Join-Path $PSScriptRoot 'apps\server\dist\start-shared.js'
if (!(Test-Path -LiteralPath $entry)) { throw 'Shared launcher missing. Extract the full Windows package.' }
$aliasPath = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\OpenAI.Codex_2p2nqsd0c76g0\chatgpt-desktop.exe'
if (!(Test-Path -LiteralPath $aliasPath -PathType Leaf)) { throw 'Codex application alias is unavailable.' }
$file = Join-Path $state 'shared-endpoint.dpapi'
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $runtime
$start.Arguments = '"' + $entry + '" "' + $image + '" "' + $bin + '" "' + $file + '" "' + $aliasPath + '"'
$start.WorkingDirectory = $PSScriptRoot
$start.CreateNoWindow = $true
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
if (Get-Process -Name ChatGPT -ErrorAction SilentlyContinue) { exit 1 }
$process = [Diagnostics.Process]::Start($start)
try {
    # This is a single acknowledgement. Node owns the relay for the desktop lifetime.
    $result = $process.StandardOutput.ReadLine()
    if ($result -ceq 'ready') { exit 0 }
    exit 1
} finally { $process.Dispose() }
