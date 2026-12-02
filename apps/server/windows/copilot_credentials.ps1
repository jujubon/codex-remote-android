param([ValidateSet('protect','unprotect')][string]$Operation)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$inputValue = [Console]::In.ReadToEnd()
if ($Operation -eq 'protect') {
    $clear = [Text.Encoding]::UTF8.GetBytes($inputValue)
    try {
        $encrypted = [Security.Cryptography.ProtectedData]::Protect($clear, $null, 'CurrentUser')
        [Console]::Out.Write([Convert]::ToBase64String($encrypted))
    } finally { [Array]::Clear($clear, 0, $clear.Length) }
} else {
    $clear = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($inputValue), $null, 'CurrentUser')
    try { [Console]::Out.Write([Text.Encoding]::UTF8.GetString($clear)) }
    finally { [Array]::Clear($clear, 0, $clear.Length) }
}
