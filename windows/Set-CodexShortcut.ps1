# Explicit opt-in. Only replace a verified desktop link to the installed Windows app.
param([switch]$Restore, [string]$ShortcutPath = (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ChatGPT.lnk'))
$ErrorActionPreference = 'Stop'
$ShortcutPath = (Get-Item -LiteralPath $ShortcutPath -ErrorAction Stop).FullName
if ([IO.Path]::GetExtension($ShortcutPath) -ne '.lnk') { throw 'Expected a .lnk shortcut.' }
# LocalAppData can be redirected through an MSIX cache and a junction to
# another volume. Keep the backed-up link independent from that redirection.
$folder = Join-Path $env:USERPROFILE '.codex-mobile-remote\CodexShortcut'
$legacy = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote\CodexShortcut'
$wsh = New-Object -ComObject WScript.Shell
if ($wsh.CreateShortcut($ShortcutPath).TargetPath -eq (Join-Path $legacy 'CodexShortcut.exe')) {
    $folder = $legacy
}
$original = Join-Path $folder 'Original.lnk'
$target = Join-Path $folder 'CodexShortcut.exe'
$icon = Join-Path $folder 'ChatGPT.ico'
$shell = New-Object -ComObject Shell.Application
function Test-OriginalLink([string]$Path) {
    $dir = $shell.NameSpace([IO.Path]::GetDirectoryName($Path))
    $item = $dir.ParseName([IO.Path]::GetFileName($Path))
    $app = 'OpenAI.Codex_2p2nqsd0c76g0!App'
    return $item.GetLink.Target.Path -ceq $app -and
        $item.ExtendedProperty('System.Link.TargetParsingPath') -ceq $app -and
        !$wsh.CreateShortcut($Path).Arguments
}
function Test-ManagedLink([string]$Path) {
    $link = $wsh.CreateShortcut($Path)
    return $link.TargetPath -eq $target -and !$link.Arguments
}

$before = (Get-FileHash -LiteralPath $ShortcutPath).Hash
$managed = Test-ManagedLink $ShortcutPath
if (!$managed -and !(Test-OriginalLink $ShortcutPath)) { throw 'Unrecognized shortcut. Nothing changed.' }
if ($Restore -and !$managed) { return }
New-Item -ItemType Directory -Path $folder -Force | Out-Null
if ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected folder redirection.' }
if (!$managed -and !(Test-Path -LiteralPath $original)) { [IO.File]::Copy($ShortcutPath, $original) }
if (!(Test-Path -LiteralPath $original) -or !(Test-OriginalLink $original)) { throw 'Original shortcut backup unavailable.' }
if (!$managed -and (Get-FileHash -LiteralPath $original).Hash -ne $before) { throw 'The original link has changed.' }
$stage = Join-Path ([IO.Path]::GetDirectoryName($ShortcutPath)) ('.rovedock-' + [guid]::NewGuid().ToString('N') + '.lnk')
if ($Restore) {
    [IO.File]::Copy($original, $stage)
} else {
    $settings = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $env:LOCALAPPDATA 'CodexMobileRemote\DesktopLifecycle\settings.json') | ConvertFrom-Json
    if (!$settings.enabled -or $settings.companion -ne (Join-Path $PSScriptRoot 'Start-CodexMobile.ps1')) {
        throw 'Enable desktop lifecycle from this installation first.'
    }
    $source = Join-Path $PSScriptRoot 'CodexShortcut.exe'
    $pkg = Get-AppxPackage OpenAI.Codex | Where-Object PublisherId -eq '2p2nqsd0c76g0' | Select-Object -First 1
    $ico = Join-Path $pkg.InstallLocation 'app\resources\icon-chatgpt.ico'
    if (!(Test-Path -LiteralPath $ico)) { $ico = Join-Path $pkg.InstallLocation 'app\resources\chatgpt-app-light.ico' }
    [IO.File]::Copy($ico, $icon, $true)
    [IO.File]::Copy($source, $target, $true)
    if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $target).Hash) { throw 'Launcher verification failed.' }
    if ($managed) { return }
    $link = $wsh.CreateShortcut($stage)
    $link.TargetPath = $target
    $link.WorkingDirectory = $folder
    $link.IconLocation = "$icon,0"
    $link.Description = 'ChatGPT (RoveDock shared startup)'
    $link.Save()
    if (!(Test-ManagedLink $stage)) { throw 'Invalid desktop shortcut.' }
}
if ((Get-FileHash -LiteralPath $ShortcutPath).Hash -ne $before) { throw 'Shortcut changed during installation.' }
[IO.File]::Replace($stage, $ShortcutPath, [System.Management.Automation.Language.NullString]::Value)
