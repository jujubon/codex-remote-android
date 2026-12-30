# Synthetic process inventory only. Exercise the shipping inspector without
# passing a close target or looking up the user's shared endpoint.
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot '..\apps\server\windows\Switch-Desktop.ps1'
$root = 'C:\Program Files\WindowsApps\OpenAI.Codex_1.2.3_x64__2p2nqsd0c76g0\app'
$exe = "$root\ChatGPT.exe"
$adapterPath = Join-Path $env:USERPROFILE '.codex-mobile-remote\CodexShortcut\CockpitCodexCli.exe'
$bin = "$root\resources\codex.exe"
function New-TestProcess($number, $parent, $image, $argsText) {
    [pscustomobject]@{ ProcessId=$number; ParentProcessId=$parent; Name=[IO.Path]::GetFileName($image)
        ExecutablePath=$image; CreationDate=([datetime]'2026-01-01').AddSeconds($number); CommandLine='"'+$image+'" '+$argsText }
}
function Get-CimInstance { param($ClassName,$Filter) $mockInventory }
function Assert-DesktopKind($expectedKind, $items) {
    $mockInventory = $items
    $result = (& $script) | ConvertFrom-Json
    if ($result.kind -cne $expectedKind) {throw "Expected $expectedKind, got $($result.kind)"}
    if ($expectedKind -eq 'normal' -and (!$result.identity -or $result.server)) {throw 'Invalid native identity'}
}
$main = New-TestProcess 10 3 $exe ''
$utility = New-TestProcess 11 10 $exe '--type=utility'
$adapter = New-TestProcess 12 11 $adapterPath 'app-server --analytics-default-enabled'
$base = @($main,$utility,$adapter)
$direct = New-TestProcess 13 12 $bin 'app-server --analytics-default-enabled'
$helper = New-TestProcess 14 10 $adapterPath '--enable other'
Assert-DesktopKind normal ($base + @($direct,$helper))
Assert-DesktopKind unknown $base
Assert-DesktopKind unknown ($base + (New-TestProcess 14 12 'C:\other\codex.exe' 'app-server'))
Assert-DesktopKind unknown ($base + (New-TestProcess 14 12 $bin 'app-server --listen ws://127.0.0.1:1'))
Assert-DesktopKind unknown ($base + (New-TestProcess 14 10 $bin 'app-server'))
Assert-DesktopKind unknown ($base + (New-TestProcess 9 12 $bin 'app-server'))
Assert-DesktopKind unknown ($base + $direct + (New-TestProcess 15 12 $bin 'app-server'))
Assert-DesktopKind multiple ($base + $direct + (New-TestProcess 18 2 $exe ''))
$node = New-TestProcess 15 12 'C:\node.exe' '"C:\app\apps\server\dist\start-cockpit.js"'
Assert-DesktopKind cockpit ($base + $node + (New-TestProcess 16 15 $bin 'app-server --listen ws://127.0.0.1:1'))
$main.CommandLine += ' --user-data-dir=custom'
Assert-DesktopKind unknown ($base + $direct)
'10 Cockpit window routing checks passed.'
