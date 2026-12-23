using System;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

// Cockpit 1.6.6's per-desktop CLI override. No changes to the installed app,
// the user's ordinary CLI, or the environment of other desktop launches.
internal static class CockpitCodexCli
{
    public sealed class Settings {
        public bool enabled { get; set; }
        public string companion { get; set; }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern int GetCurrentPackagePath(ref uint size, StringBuilder path);

    static string DesktopBin(string root) {
        if (String.IsNullOrEmpty(root) || !Path.IsPathRooted(root)) return null;
        var path = Path.Combine(root, @"app\resources\codex.exe");
        return File.Exists(path) ? path : null;
    }

    static string ResolveCli() {
        uint length = 32768;
        var package = new StringBuilder((int)length);
        if (GetCurrentPackagePath(ref length, package) == 0) {
            var bin = DesktopBin(package.ToString());
            if (bin != null) return bin;
        }
        // Unpackaged child of the registered desktop utility process.
        try {
            using (var self = Process.GetCurrentProcess())
            using (var query = new ManagementObject("Win32_Process.Handle='" + self.Id + "'"))
            using (var parent = Process.GetProcessById(Convert.ToInt32(query["ParentProcessId"]))) {
                if (parent.ProcessName.Equals("ChatGPT", StringComparison.OrdinalIgnoreCase)) {
                    var bin = DesktopBin(Path.GetDirectoryName(Path.GetDirectoryName(parent.MainModule.FileName)));
                    if (bin != null) return bin;
                }
            }
        } catch { }
        var saved = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "desktop-root.txt");
        return File.Exists(saved) ? DesktopBin(File.ReadAllText(saved).Trim()) : null;
    }

    static void Pump(Stream source, Stream destination) {
        var buffer = new byte[32768];
        int length;
        while ((length = source.Read(buffer, 0, buffer.Length)) > 0) {
            destination.Write(buffer, 0, length);
            destination.Flush();
        }
    }

    static int Run(string image, string args, bool shared) {
        var info = new ProcessStartInfo(image, args) { UseShellExecute = false, CreateNoWindow = true };
        info.EnvironmentVariables.Remove("CODEX_CLI_PATH");
        info.EnvironmentVariables.Remove("COCKPIT_CODEX_DESKTOP_CLI_PATH");
        info.RedirectStandardInput = info.RedirectStandardOutput = true;
        using (var p = Process.Start(info)) {
            var output = p.StandardOutput.BaseStream;
            if (shared) {
                // Do not touch the desktop pipes until the authenticated server
                // is ready. Failed startup can still use the native executable.
                var one = new byte[1];
                var read = output.ReadAsync(one, 0, 1);
                if (!read.Wait(22000) || read.Result != 1 || one[0] != 1) {
                    p.StandardInput.Close();
                    return 78;
                }
            }
            // After committing stdin, never treat a disconnect as a retry.
            try {
                var writer = new System.Threading.Thread(() => {
                    try { Pump(Console.OpenStandardInput(), p.StandardInput.BaseStream); }
                    catch (Exception) { }
                    finally { try { p.StandardInput.Close(); } catch (Exception) { } }
                });
                writer.IsBackground = true;
                writer.Start();
                Pump(output, Console.OpenStandardOutput());
                p.WaitForExit();
                return shared && p.ExitCode == 78 ? 1 : p.ExitCode;
            } catch { return 1; }
        }
    }

    static string Quote(string path) { return "\"" + path + "\""; }

    static string Node() {
        return Path.Combine(Environment.GetEnvironmentVariable("USERPROFILE"),
            @".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe");
    }

    static string Companion(string local) {
        var settings = new JavaScriptSerializer().Deserialize<Settings>(
            File.ReadAllText(Path.Combine(local, @"DesktopLifecycle\settings.json")));
        if (!settings.enabled || !Path.IsPathRooted(settings.companion) || !File.Exists(settings.companion))
            throw new IOException();
        return Path.GetDirectoryName(settings.companion);
    }

    // Cockpit's switch-only hook. Use the registered desktop package so its
    // default profile is also discoverable on the following native switch.
    static int OpenShared(string state) {
        uint length = 32768;
        var package = new StringBuilder((int)length);
        if (GetCurrentPackagePath(ref length, package) != 0 ||
            !Path.GetFileName(package.ToString()).StartsWith("OpenAI.Codex_", StringComparison.OrdinalIgnoreCase))
            return 1;
        var cli = DesktopBin(package.ToString());
        var image = Path.Combine(package.ToString(), @"app\ChatGPT.exe");
        var entry = Path.Combine(Companion(state), @"apps\server\dist\start-shared.js");
        if (cli == null || !File.Exists(entry) || Process.GetProcessesByName("ChatGPT").Length != 0) return 1;
        var args = Quote(entry) + " " + Quote(image) + " " + Quote(cli) + " " +
            Quote(Path.Combine(state, "shared-endpoint.dpapi")) + " " + Quote(image);
        using (Process.Start(new ProcessStartInfo(Node(), args) {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(entry)
        })) { return 0; }
    }

    static int Main(string[] args) {
        var state = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "CodexMobileRemote");
        if (args.Length == 1 && args[0] == "--rove-shared") {
            try { return OpenShared(state); } catch { return 1; }
        }
        var bin = ResolveCli();
        if (bin == null) return 1;
        // Keep Windows quoting and escaping intact, including -c JSON values.
        string line = Environment.CommandLine;
        int pos = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        string tail = pos > 0 ? line.Substring(pos).TrimStart() : "";
        if (Array.IndexOf(args, "app-server") >= 0 && Array.IndexOf(args, "--startup-oauth") < 0 &&
            Environment.GetEnvironmentVariable("CODEX_APP_SERVER_FORCE_CLI") != "1" &&
            String.IsNullOrEmpty(Environment.GetEnvironmentVariable("CODEX_APP_SERVER_WS_URL"))) {
            try {
                var node = Node();
                var entry = Path.Combine(Companion(state), @"apps\server\dist\start-cockpit.js");
                if (File.Exists(entry) && File.Exists(node)) {
                    var command = Quote(entry) + " " + Quote(bin) + " " +
                        Quote(Path.Combine(state, "shared-endpoint.dpapi")) + " " + tail;
                    var exit = Run(node, command, true);
                    if (exit != 78) return exit;
                }
            } catch (IOException) { }
              catch (UnauthorizedAccessException) { }
              catch (ArgumentException) { }
              catch (InvalidOperationException) { }
              catch (System.ComponentModel.Win32Exception) { }
              catch (AggregateException) { }
        }
        return Run(bin, tail, false);
    }
}
