$ErrorActionPreference = 'Stop'
$main = Get-Content -Raw (Join-Path $PSScriptRoot '..\windows\CodexShortcut.cs')
$cases = @'
public static class ShortcutTests {
    public static void Run(string path) {
        int normal = 0, started = 0;
        bool running = true;
        Func<bool> alive = () => running;
        Action ordinary = () => { normal++; };
        Func<int> shared = () => { started++; return 0; };
        CodexShortcut.Open(alive, shared, ordinary, path);
        if (started != 0 || normal != 1) throw new Exception("Existing desktop");
        running = false;
        CodexShortcut.Open(alive, shared, ordinary, path);
        if (started != 1 || normal != 1) throw new Exception("Shared start");
        CodexShortcut.Open(alive, () => 1, ordinary, path);
        if (normal != 2) throw new Exception("Setup failure");
        CodexShortcut.Open(alive, () => {throw new IOException();}, ordinary, path);
        if (normal != 3) throw new Exception("Missing installation");
        CodexShortcut.Open(alive, () => { running = true; return 1; }, ordinary, path);
        if (normal != 3 || !File.Exists(path)) throw new Exception("Never restart a live desktop");
        CodexShortcut.Open(alive, shared, ordinary, path);
        if (normal != 4 || !File.Exists(path)) throw new Exception("Focus while pending");
        running = false;
        CodexShortcut.Open(alive, shared, ordinary, path);
        if (normal != 5 || started != 1 || File.Exists(path)) throw new Exception("Next launch fallback");
        CodexShortcut.Open(alive, shared, ordinary, path);
        if (normal != 5 || started != 2) throw new Exception("Retry on subsequent launch");
    }
}
'@
Add-Type -TypeDefinition ($main + [Environment]::NewLine + $cases) -ReferencedAssemblies 'System.Web.Extensions.dll','System.dll'
[ShortcutTests]::Run((Join-Path $env:TEMP ([guid]::NewGuid().ToString('N') + '.shortcut-test')))
Write-Output '8 shortcut routing checks passed.'
