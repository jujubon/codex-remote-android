$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$dir = Join-Path $env:LOCALAPPDATA 'CodexMobileRemote'
if (!(Test-Path -LiteralPath $dir -PathType Container)) { throw '请先运行一次 Windows 配套服务。' }
$path = Join-Path $dir 'emqx.dpapi'
Write-Host 'RoveDock · EMQX 备用通道（仅适用于隧道模式）'
Write-Host '保存后，配套服务将连接这个部署的 8883 端口。输入 OFF 关闭，直接回车取消。'
$broker = (Read-Host '请粘贴 EMQX Serverless 概览页的完整域名').Trim().ToLowerInvariant()
if (!$broker) { return }
if ($broker -eq 'off') {
    $data = 'disabled'
} else {
    if ($broker -cnotmatch '^(?:[a-z0-9][a-z0-9-]{0,62}\.){1,6}emqxsl\.(cn|com)$') { throw '域名格式不正确，请不要填写协议或端口。' }
    $secure = Read-Host '输入 rovedock-pc 密码（隐藏输入）' -AsSecureString
    if (!$secure.Length) { return }
    try {
        $json = @{host=$broker; password=[Net.NetworkCredential]::new('', $secure).Password} | ConvertTo-Json -Compress
        $bytes = [Text.Encoding]::UTF8.GetBytes($json)
        $data = [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes,$null,'CurrentUser'))
    } finally {
        $secure.Dispose()
        $json = $null
        if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
    }
}
[IO.File]::WriteAllText($path,$data,[Text.Encoding]::ASCII)
Write-Host '设置已保存。运行中的新版配套服务会在 10 秒内读取设置。'
