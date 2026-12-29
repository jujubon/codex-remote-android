using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Tray = System.Windows.Forms;

namespace RoveDock {
    public class Row {
        public string key { get; set; }
        public string title { get; set; }
        public string state { get; set; }
        public string detail { get; set; }
        public string source { get; set; }
        public string advice { get; set; }
        public bool active { get; set; }
        public bool canStop { get; set; }
        public bool canRelease { get; set; }
        public bool canReconnect { get; set; }
        public double since { get; set; }
        bool attention { get { return (state ?? "").StartsWith("待"); } }
        public string background { get { return attention ? "#FFF0D5" : active || canReconnect ? "#D9F3E9" : "#EAF0F4"; } }
        public string color { get { return attention ? "#88500A" : active || canReconnect ? "#065D4D" : "#425F6E"; } }
        public string line { get { return source + "   ·   " + detail; } }
        public override string ToString() { return title + " " + state; }
    }

    public class Snapshot {
        public bool ok { get; set; }
        public string message { get; set; }
        public string version { get; set; }
        public string desktop { get; set; }
        public string instance { get; set; }
        public string notice { get; set; }
        public int running { get; set; }
        public int loaded { get; set; }
        public int services { get; set; }
        public bool incomplete { get; set; }
        public Row[] rows { get; set; }
    }

    public class Center {
        public readonly Window View;
        readonly ListBox items;
        readonly TextBox search;
        readonly RadioButton running, diagnosis;
        readonly DispatcherTimer timer = new DispatcherTimer();
        readonly string root = AppDomain.CurrentDomain.BaseDirectory;
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
        Tray.NotifyIcon tray;
        Snapshot snapshot;
        bool busy, stale = true, dialog, closing;
        string receipt;
        DateTime checkedAt;
        T Find<T>(string name) where T : class { return (T)View.FindName(name); }
        TextBlock Label(string name) { return Find<TextBlock>(name); }
        Button Button(string name) { return Find<Button>(name); }
        Row Selected { get { return items.SelectedItem as Row; } }
        static Visibility Visible(bool show) { return show ? Visibility.Visible : Visibility.Collapsed; }

        public Center(bool live) {
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("TaskCenter.xaml"))
                View = (Window)XamlReader.Load(stream);
            items = Find<ListBox>("Items");
            search = Find<TextBox>("Search");
            running = Find<RadioButton>("Running");
            diagnosis = Find<RadioButton>("Diagnosis");
            search.TextChanged += delegate { Filter(); };
            running.Checked += delegate { Filter(); };
            diagnosis.Checked += delegate { Filter(); };
            items.SelectionChanged += delegate { ShowDetail(); };
            Button("Refresh").IsEnabled = false;
            Button("Copy").IsEnabled = false;
            ShowDetail();
            if (!live) return;
            Button("Refresh").Click += async delegate { receipt = null; await Refresh(); };
            Button("Stop").Click += async delegate { await Confirm("stop"); };
            Button("Reconnect").Click += async delegate { await Confirm("reconnect"); };
            Button("Release").Click += async delegate { await Confirm("release"); };
            Button("Copy").Click += delegate { CopySummary(); };
            View.KeyDown += async delegate(object sender, KeyEventArgs e) {
                if (e.Key == Key.F5) { receipt = null; await Refresh(); }
                if (e.Key == Key.F && Keyboard.Modifiers == ModifierKeys.Control) { search.Focus(); search.SelectAll(); }
            };
            timer.Interval = TimeSpan.FromSeconds(20);
            timer.Tick += async delegate {
                if (View.IsVisible && !dialog && !busy && DateTime.Now.Subtract(checkedAt).TotalSeconds >= 15) await Refresh();
            };
            View.Loaded += async delegate {
                if (tray == null) CreateTray();
                timer.Start();
                await Refresh();
            };
            View.StateChanged += delegate {
                if (View.WindowState == WindowState.Minimized && tray != null) { View.Hide(); timer.Stop(); }
            };
            View.Closed += delegate {
                closing = true;
                timer.Stop();
                if (tray != null) { tray.Visible = false; tray.ContextMenuStrip.Dispose(); tray.Icon.Dispose(); tray.Dispose(); }
            };
        }

        public void Present(Snapshot data) {
            if (data == null || !data.ok || data.rows == null) throw new InvalidDataException();
            snapshot = data;
            checkedAt = DateTime.Now;
            stale = false;
            Label("Version").Text = "随行台  " + data.version;
            Label("Summary").Text = data.desktop + "   ·   " + data.services + " 个服务   ·   已加载 " + data.loaded + " 个对话";
            running.Content = "进行中  " + data.running;
            Label("Notice").Text = data.notice;
            Find<Border>("NoticeBox").Visibility = Visible(!String.IsNullOrEmpty(data.notice));
            Button("Copy").IsEnabled = true;
            if (tray != null) tray.Text = "随行台 · " + data.running + " 个运行中的对话";
            Filter();
            Label("Status").Text = receipt ?? (checkedAt.ToString("HH:mm:ss") + " 已核对   ·   最小化到托盘，关闭窗口仅退出任务中心。");
            Enabled();
        }

        void Filter() {
            string query = search.Text.Trim();
            Find<TextBlock>("SearchHint").Visibility = Visible(query.Length == 0);
            if (snapshot == null) return;
            Row prior = Selected;
            bool active = running.IsChecked == true;
            var rows = snapshot.rows.Where(r => (!active || r.active) && (query.Length == 0 ||
                (r.title + " " + r.line + " " + r.state).IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0)).ToList();
            items.ItemsSource = rows;
            items.SelectedItem = rows.FirstOrDefault(r => prior != null && r.key == prior.key) ?? rows.FirstOrDefault();
            Find<StackPanel>("Empty").Visibility = Visible(rows.Count == 0);
            Label("EmptyTitle").Text = query.Length != 0 ? "没有匹配的结果" : snapshot.incomplete ? "状态待核实" :
                active ? "没有运行中的共享对话" : "未发现共享服务";
            Label("EmptyHint").Text = query.Length != 0 ? "换个关键词或清空搜索框。" : active
                ? "打开「占用诊断」检查已加载的对话及原服务。" : "通过共享快捷方式或已接入的 Cockpit 打开 Codex。普通窗口可继续独立使用。";
            ShowDetail();
        }

        void ShowDetail() {
            Row row = Selected;
            Find<ScrollViewer>("DetailScroll").ScrollToHome();
            string since = "";
            if (row != null && row.since > 0) {
                double seconds = row.since > 1e11 ? row.since / 1000 : row.since;
                if (seconds < 4e9) since = "\n开始于 " + new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddSeconds(seconds).ToLocalTime().ToString("MM-dd HH:mm:ss");
            }
            Label("DetailState").Text = row == null ? "操作说明" : row.state;
            Label("TitleText").Text = row == null ? "保留桌面控制" : row.title;
            Label("Details").Text = row == null ? "这里只显示本机已核实的共享服务。" : row.detail + "\n" + row.source + since;
            Label("Advice").Text = row == null ? "在「占用诊断」中选择服务，查看重连或释放条件。普通 Codex 窗口可在原应用中继续操作。" : row.advice;
            Label("Warning").Text = row == null ? "打开任务中心不会启动、接管或停止任何对话。" :
                row.canStop ? "关联命令可能中断，独立实验可能继续运行。" :
                row.canRelease ? "只释放空闲服务，保留对话记录。" : "";
            Button("Stop").Visibility = Visible(row != null && row.canStop);
            Button("Reconnect").Visibility = Visible(row != null && row.canReconnect);
            Button("Release").Visibility = Visible(row != null && row.canRelease);
        }

        void Enabled() {
            Button("Refresh").IsEnabled = !busy;
            Button("Copy").IsEnabled = !stale && !busy;
            foreach (string name in new[] { "Stop", "Release", "Reconnect" }) Button(name).IsEnabled = !busy && !stale;
        }

        void CopySummary() {
            if (snapshot == null || stale) return;
            try {
                Clipboard.SetText(String.Format("随行台 {0}   {1}\n{2}   服务 {3}   加载 {4}   活动 {5}   完整核对 {6}",
                    snapshot.version, checkedAt.ToString("yyyy-MM-dd HH:mm:ss"), snapshot.desktop,
                    snapshot.services, snapshot.loaded, snapshot.running, snapshot.incomplete ? "否" : "是"));
                Label("Status").Text = "已复制脱敏摘要，不包含标题、路径、对话编号、进程号或账号。";
            } catch { Label("Status").Text = "剪贴板当前不可用，请稍后再试。"; }
        }

        async Task Refresh() {
            if (busy || closing || dialog) return;
            busy = true;
            Enabled();
            Label("Status").Text = "正在核对执行服务与轮次…";
            try { Present(await Request("list", null)); }
            catch {
                stale = true;
                Find<StackPanel>("Empty").Visibility = snapshot == null ? Visibility.Visible : Find<StackPanel>("Empty").Visibility;
                Label("EmptyTitle").Text = "未能读取任务";
                Label("Status").Text = (receipt ?? "") + " 无法刷新，已禁用旧列表操作。请检查配套服务后重试。";
            } finally { busy = false; Enabled(); }
        }

        async Task Confirm(string action) {
            Row row = Selected;
            if (row == null || stale || busy || dialog || closing) return;
            if (action == "stop" ? !row.canStop : action == "release" ? !row.canRelease : !row.canReconnect) return;
            string prompt = action == "stop" ? "仅停止选中的这一轮？相关命令可能中断，独立实验仍需另行核实。" :
                action == "release" ? "确认重新核实后释放此空闲服务？发现任务、终端或待办时将取消操作。" :
                "使用原账号和原配置打开 Codex 并接回这项服务？当前桌面已打开或身份变化时将取消。";
            dialog = true;
            MessageBoxResult answer;
            try {
                answer = MessageBox.Show(View, row.title + "\n" + row.line + "\n\n" + prompt, "核对操作范围",
                    MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No);
            } finally { dialog = false; }
            if (answer != MessageBoxResult.Yes || row != Selected || busy || stale) return;
            busy = true;
            Enabled();
            Label("Status").Text = "正在重新核实，请勿重复提交…";
            try {
                var result = await Request(action, row.key);
                if (result.ok && action == "reconnect") {
                    if (!Regex.IsMatch(result.instance ?? "", @"\A[0-9a-f-]{36}\z")) throw new InvalidDataException();
                    string script = Path.Combine(root, "Start-SharedCodex.ps1");
                    string ps = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
                    bool connected = await Launch(ps, "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File \"" +
                        script + "\" -Reconnect " + result.instance, null, 40000) == "";
                    receipt = connected ? "已接回原服务。请在 Codex 中打开原对话。" : "未确认连接。请核对原账号和配置，不会重复启动。";
                } else receipt = result.message;
            } catch { receipt = "操作结果尚未确认，请核对当前状态，不会自动重试。"; }
            finally { busy = false; stale = true; Enabled(); }
            await Refresh();
        }

        async Task<Snapshot> Request(string action, string key) {
            string bin = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                @".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe");
            if (!File.Exists(bin)) bin = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"nodejs\node.exe");
            string entry = Path.Combine(root, @"apps\server\dist\task-center-cli.js");
            if (!File.Exists(bin) || !File.Exists(entry)) throw new FileNotFoundException();
            string result = await Launch(bin, "\"" + entry + "\"", json.Serialize(new { action, key }), 45000);
            return json.Deserialize<Snapshot>(result);
        }

        async Task<string> Launch(string bin, string args, string input, int timeout) {
            var info = new ProcessStartInfo(bin, args) {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, StandardOutputEncoding = new UTF8Encoding(false),
                RedirectStandardError = true
            };
            foreach (string name in new[] { "CMR_TOKEN", "CMR_DEVICE_ADMIN_KEY", "NODE_OPTIONS", "NODE_PATH" })
                info.EnvironmentVariables.Remove(name);
            using (var proc = Process.Start(info)) {
                var output = proc.StandardOutput.ReadToEndAsync();
                var errors = proc.StandardError.ReadToEndAsync();
                if (input != null) {
                    byte[] bytes = Encoding.UTF8.GetBytes(input);
                    await proc.StandardInput.BaseStream.WriteAsync(bytes, 0, bytes.Length);
                }
                proc.StandardInput.Close();
                var done = Task.Run(() => proc.WaitForExit(timeout));
                if (!await done) throw new TimeoutException();
                if (proc.ExitCode != 0) {
                    if (input == null) return "failed";
                    throw new InvalidOperationException();
                }
                // A desktop may inherit a pipe. Its lifetime is independent.
                if (input == null) return "";
                await errors;
                return await output;
            }
        }

        [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr handle);
        System.Drawing.Icon Brand() {
            var graphic = new System.Windows.Media.DrawingVisual();
            using (var ctx = graphic.RenderOpen()) ctx.DrawImage(View.Icon, new Rect(0, 0, 40, 40));
            var bitmap = new RenderTargetBitmap(40, 40, 96, 96, System.Windows.Media.PixelFormats.Pbgra32);
            bitmap.Render(graphic);
            var png = new PngBitmapEncoder();
            png.Frames.Add(BitmapFrame.Create(bitmap));
            using (var mem = new MemoryStream()) {
                png.Save(mem);
                mem.Position = 0;
                using (var image = new System.Drawing.Bitmap(mem)) {
                    var handle = image.GetHicon();
                    try { return (System.Drawing.Icon)System.Drawing.Icon.FromHandle(handle).Clone(); }
                    finally { DestroyIcon(handle); }
                }
            }
        }

        void CreateTray() {
            var menu = new Tray.ContextMenuStrip();
            menu.Items.Add("打开任务中心", null, delegate { Restore(); });
            menu.Items.Add("查看对话占用", null, delegate { diagnosis.IsChecked = true; Restore(); });
            menu.Items.Add(new Tray.ToolStripSeparator());
            menu.Items.Add("退出任务中心", null, delegate { View.Close(); });
            tray = new Tray.NotifyIcon { Icon = Brand(), Text = "随行台 · 任务中心", ContextMenuStrip = menu, Visible = true };
            tray.DoubleClick += delegate { Restore(); };
        }

        public async void Restore() {
            if (closing) return;
            View.Show();
            View.WindowState = WindowState.Normal;
            View.Activate();
            timer.Start();
            await Refresh();
        }

        [STAThread]
        public static void Main() {
            string key = @"Local\RoveDock.TaskCenter." + Assembly.GetExecutingAssembly().ManifestModule.ModuleVersionId.ToString("N");
            bool owner;
            using (var gate = new Mutex(true, key, out owner))
            using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, key + ".show")) {
                if (!owner) { activate.Set(); return; }
                try {
                    var app = new Application();
                    var center = new Center(true);
                    var pending = ThreadPool.RegisterWaitForSingleObject(activate, (state, timedOut) => {
                        if (!app.Dispatcher.HasShutdownStarted) app.Dispatcher.BeginInvoke(new Action(center.Restore));
                    }, null, Timeout.Infinite, false);
                    try { app.Run(center.View); } finally { pending.Unregister(null); }
                } catch {
                    MessageBox.Show("任务中心无法打开。请使用同目录的 Task-Control.cmd，检查 Windows 配套文件是否完整。", "随行台");
                } finally { gate.ReleaseMutex(); }
            }
        }
    }
}
