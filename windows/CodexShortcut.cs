using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;

// This small launcher lives outside versioned installations. Never replace or
// stop a running desktop, even if the shared startup handshake failed.
internal static class CodexShortcut
{
    public sealed class Settings
    {
        public bool enabled { get; set; }
        public string companion { get; set; }
    }

    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string Retry = Path.Combine(Root, "normal-next-launch");
    static bool Running() { return Process.GetProcessesByName("ChatGPT").Length != 0; }

    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);

    static void Normal()
    {
        // The registered shell entry and the execution alias can use different
        // profiles. Focus the existing window instead of activating both.
        var current = Process.GetProcessesByName("ChatGPT");
        foreach (var p in current) {
            try {
                if (p.SessionId != Process.GetCurrentProcess().SessionId) continue;
                var handle = p.MainWindowHandle;
                if (handle == IntPtr.Zero) continue;
                if (IsIconic(handle)) ShowWindowAsync(handle, 9);
                SetForegroundWindow(handle);
                return;
            } catch (InvalidOperationException) {}
        }
        if (current.Length != 0) {
            // Reopen the tray instance through the same entry it used at startup.
            var alias = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"Microsoft\WindowsApps\OpenAI.Codex_2p2nqsd0c76g0\chatgpt-desktop.exe");
            var endpoint = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"CodexMobileRemote\shared-endpoint.dpapi");
            if (File.Exists(endpoint) && new FileInfo(endpoint).Length > 100) {
                if (File.Exists(alias)) Process.Start(new ProcessStartInfo(alias) { UseShellExecute = false, CreateNoWindow = true });
                return;
            }
        }
        var original = Path.Combine(Root, "Original.lnk");
        if (File.Exists(original)) {
            try { Process.Start(new ProcessStartInfo(original) { UseShellExecute = true }); return; }
            catch { /* Use the registered application if the backup is unavailable. */ }
        }
        Process.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"),
            @"shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App");
    }

    static int StartShared()
    {
        var path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            @"CodexMobileRemote\DesktopLifecycle\settings.json");
        var settings = new JavaScriptSerializer().Deserialize<Settings>(File.ReadAllText(path));
        if (!settings.enabled || !Path.IsPathRooted(settings.companion) || !File.Exists(settings.companion)
            || !String.Equals(Path.GetFileName(settings.companion), "Start-CodexMobile.ps1", StringComparison.OrdinalIgnoreCase))
            return 1;
        var directory = Path.GetDirectoryName(settings.companion);
        var script = Path.Combine(directory, "Start-SharedCodex.ps1");
        if (!File.Exists(script) || !File.Exists(Path.Combine(directory, "CodexShortcut.exe"))) return 1;
        var ps = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        using (var p = Process.Start(new ProcessStartInfo(ps) {
            Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\"",
            WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true
        })) {
            p.WaitForExit();
            return p.ExitCode;
        }
    }

    internal static void Open(Func<bool> running, Func<int> startShared, Action normal, string retry)
    {
        if (running()) { normal(); return; }
        if (File.Exists(retry)) {
            try { File.Delete(retry); } catch {}
            normal();
            return;
        }
        int status;
        try { status = startShared(); } catch { status = 1; }
        if (status == 0) return;
        if (running()) {
            // A desktop already exists. Use ordinary mode on the next
            // cold launch instead of restarting it behind the user's back.
            try { File.WriteAllText(retry, "pending"); } catch {}
            return;
        }
        normal();
    }

    static void Main()
    {
        using (var gate = new Mutex(false, @"Local\RoveDock.CodexShortcut")) {
            try { if (!gate.WaitOne(0)) return; } catch (AbandonedMutexException) {}
            try {
                Open(Running, StartShared, Normal, Retry);
            } finally { gate.ReleaseMutex(); }
        }
    }
}
