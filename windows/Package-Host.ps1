param([Parameter(Mandatory=$true)][string]$PythonDirectory, [switch]$Preview)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
& node.exe (Join-Path $root 'scripts\check-workspace.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Workspace check failed. Verify source files before packaging.' }
$version = [regex]::Match((Get-Content -LiteralPath "$root\apps\server\src\config.ts" -Raw), 'HOST_VERSION = "([0-9.]+)"').Groups[1].Value
if (!$version) { throw 'Could not determine the Windows companion version.' }
$label = if ($Preview) { "$version-preview" } else { $version }
$stage = Join-Path $root "dist\Windows-$label"
$target = Join-Path $stage 'apps\server'
$modules = Join-Path $stage 'node_modules'
$protocol = Join-Path $modules '@codex-mobile\protocol'
foreach ($dir in @($stage, $target, $modules, $protocol)) { New-Item -Force -ItemType Directory $dir | Out-Null }
foreach ($name in @('Start.cmd','Set-CockpitShared.ps1','Set-CockpitDesktopCli.ps1','Set-CodexShortcut.ps1','Start-SharedCodex.cmd','Start-SharedCodex.ps1','Start-VPN.cmd','Start-Tunnel.cmd','Start-CodexMobile.ps1','Enable-Autostart.cmd','Disable-Autostart.cmd',
    'Set-DesktopLifecycle.ps1','Watch-CodexDesktop.ps1','Update-Companion.ps1','Install-LocalUpdate.ps1','Tunnel-Recovery.ps1','Set-CampusMail.cmd','Set-CampusMail.ps1',
    'Phone-Reading-Window.cmd','Phone-Reading-Window.ps1','PhoneReader.Core.ps1','PhoneReader.xaml','Enable-Trusted-LAN.cmd',
    'Device-Pairing.cmd','Device-Pairing.ps1','Set-EMQX.cmd','Set-EMQX.ps1','Task-Control.cmd')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $stage -Force
}
$launcherBuild = Join-Path $stage ("watch-build-$PID.exe")
try {
    $source = Join-Path $PSScriptRoot 'DesktopWatchLauncher.cs'
    if ($PSVersionTable.PSEdition -eq 'Core') {
        # PowerShell Core Add-Type cannot emit a .NET Framework Windows executable.
        $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
        & $compiler /nologo /target:winexe "/out:$launcherBuild" $source
        if ($LASTEXITCODE -ne 0) { throw 'Could not compile DesktopWatchLauncher.' }
    } else {
        Add-Type -Path $source -OutputAssembly $launcherBuild -OutputType WindowsApplication
    }
    Move-Item -LiteralPath $launcherBuild -Destination (Join-Path $stage 'CodexRemoteWatch.exe') -Force
} finally {
    if (Test-Path -LiteralPath $launcherBuild) { Remove-Item -LiteralPath $launcherBuild }
}
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe /reference:System.Web.Extensions.dll "/out:$stage\CodexShortcut.exe" (Join-Path $PSScriptRoot 'CodexShortcut.cs')
if ($LASTEXITCODE -ne 0) { throw 'Could not compile CodexShortcut.' }
& $compiler /nologo /target:winexe /reference:System.Web.Extensions.dll /reference:System.Management.dll "/out:$stage\CockpitCodexCli.exe" (Join-Path $PSScriptRoot 'CockpitCodexCli.cs')
if ($LASTEXITCODE -ne 0) { throw 'Could not compile CockpitCodexCli.' }
$wpf = Join-Path (Split-Path -Parent $compiler) 'WPF'
& $compiler /nologo /target:winexe /codepage:65001 /optimize+ /reference:System.Web.Extensions.dll /reference:System.Xaml.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll `
    "/reference:$wpf\PresentationCore.dll" "/reference:$wpf\PresentationFramework.dll" "/reference:$wpf\WindowsBase.dll" `
    "/resource:$PSScriptRoot\TaskCenter.xaml,TaskCenter.xaml" "/out:$stage\Task-Center.exe" (Join-Path $PSScriptRoot 'TaskCenter.cs')
if ($LASTEXITCODE -ne 0) { throw 'Could not compile Task-Center.' }
$serverDist = Join-Path $target 'dist'
New-Item -Force -ItemType Directory $serverDist | Out-Null
Get-ChildItem -LiteralPath "$root\apps\server\dist" | Where-Object Name -NotMatch '\(\d+\)\.' |
    Copy-Item -Destination $serverDist -Recurse -Force
Copy-Item "$root\apps\server\windows" -Destination $target -Recurse -Force -Exclude '*.pyc','__pycache__'
Copy-Item "$root\apps\server\package.json" -Destination $target -Force
Copy-Item "$root\node_modules\ws" -Destination $modules -Force -Recurse
# Include MQTT.js and its runtime dependencies only in the Windows package.
& node.exe (Join-Path $root 'scripts\package-mqtt.mjs') $modules
if ($LASTEXITCODE -ne 0) { throw 'Could not package MQTT.js' }
# Copy production files directly. PowerShell 5.1 -Exclude does not skip nested folders.
& node.exe (Join-Path $root 'scripts\package-qr-and-zod.mjs') $modules
if ($LASTEXITCODE -ne 0) { throw 'Could not package qrcode-generator and zod' }
$copilotPackages = @('@microsoft/copilot-sdk', '@microsoft/copilot-sdk-win32-x64', 'koffi',
    '@koromix/koffi-win32-x64', 'lossless-json', 'vscode-jsonrpc')
foreach ($name in $copilotPackages) {
    $package = Join-Path "$root\node_modules" $name
    if (!(Test-Path -LiteralPath (Join-Path $package 'package.json') -PathType Leaf)) {
        throw "Run npm ci with Windows x64 optional dependencies before packaging. Missing $name."
    }
    $destination = Join-Path $modules $name
    New-Item -ItemType Directory -Force $destination | Out-Null
    Get-ChildItem -LiteralPath $package -Force | Copy-Item -Destination $destination -Force -Recurse
}
Copy-Item "$root\packages\protocol\dist","$root\packages\protocol\package.json" -Destination $protocol -Recurse -Force
Copy-Item "$root\LICENSE" -Destination $stage -Force
New-Item -ItemType Directory -Force "$stage\python" | Out-Null
Copy-Item "$PythonDirectory\*" -Destination "$stage\python" -Recurse -Force
Compress-Archive -Path "$stage\*" -DestinationPath "$root\dist\Codex-Remote-Windows-$label.zip" -Force
