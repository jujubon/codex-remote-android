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
        public string id { get; set; }
        public string badge { get; set; }
        public string project { get; set; }
        public string kind { get; set; }
        public string target { get; set; }
        public string[] actions { get; set; }
        public string receipt { get; set; }
        public bool applied { get; set; }
        public double at { get; set; }
        public string resources { get; set; }
        public double checkpointAt { get; set; }
        public string key { get; set; }
        public string title { get; set; }
        public string state { get; set; }
        public string detail { get; set; }
        public string source { get; set; }
        public string advice { get; set; }
        public bool active { get; set; }
        public bool canStop { get; set; }
        public bool canOpen { get; set; }
        public bool canSteer { get; set; }
        public bool canRelease { get; set; }
        public bool canReconnect { get; set; }
        public double since { get; set; }
        bool attention { get { return (state ?? "").StartsWith("待"); } }
        public string background { get { return attention ? "#FFF0D5" : active || canReconnect ? "#D9F3E9" : "#EAF0F4"; } }
        public string color { get { return attention ? "#88500A" : active || canReconnect ? "#065D4D" : "#425F6E"; } }
        public string line { get { return (project ?? source) + "   ·   " + detail; } }
        public override string ToString() { return title + " " + state; }
    }

    public class Snapshot {
        public bool available { get; set; }
        public string source { get; set; }
        public string receipt { get; set; }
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
        readonly RadioButton running, diagnosis, experiments;
        readonly ComboBox origin;
        readonly bool liveMode;
        bool IsLab { get { return experiments.IsChecked == true; } }
        string Source { get { return (string)((ComboBoxItem)origin.SelectedItem).Tag; } }
        string OriginName { get { return (string)((ComboBoxItem)origin.SelectedItem).Content; } }
        string sentId, sentReceipt, sentAction;
        static readonly Dictionary<string,string> effects = new Dictionary<string,string> {
            {"pause", "下一个安全点暂停当前实验，保留原进程。"},
            {"resume", "核对安全点后在原进程继续计算。后续组的设置不变。"},
            {"hold", "启动下一组前暂停等待，当前实验的运行或暂停状态不变。"},
            {"allow", "允许后续组启动。如果正在等待，下一组可立即开始。已暂停的当前实验仍需单独继续。"},
            {"end", "在下一个安全点结束这次运行及其后续组，无法在这里重新启动。"}
        };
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
            liveMode = live;
            experiments = Find<RadioButton>("Experiments");
            origin = Find<ComboBox>("Origin");
            search.TextChanged += delegate { Filter(); };
            running.Checked += delegate { ChangePage(); };
            diagnosis.Checked += delegate { ChangePage(); };
            experiments.Checked += delegate { ChangePage(); };
            origin.SelectionChanged += delegate { if (IsLab) ChangePage(); };
            items.SelectionChanged += delegate { ShowDetail(); };
            Button("Refresh").IsEnabled = false;
            Button("Copy").IsEnabled = false;
            ShowDetail();
            if (!live) return;
            Button("Refresh").Click += async delegate { receipt = null; await Refresh(); };
            Button("Stop").Click += async delegate { await Confirm("stop"); };
            Button("OpenThread").Click += async delegate { await WindowAction(false); };
            Button("Steer").Click += async delegate { await WindowAction(true); };
            Button("Reconnect").Click += async delegate { await Confirm("reconnect"); };
            Button("Release").Click += async delegate { await Confirm("release"); };
            foreach (string name in effects.Keys) {
                string op = name;
                Button(op).Click += async delegate { await ConfirmExperiment(op); };
            }
            Button("Copy").Click += delegate { CopySummary(); };
            Button("Export").Click += delegate { ExportSummary(); };
            Button("Rollback").Click += async delegate { await Rollback(); };
            View.KeyDown += async delegate(object sender, KeyEventArgs e) {
                if (e.Key == Key.F5) { receipt = null; await Refresh(); }
                if (e.Key == Key.F && Keyboard.Modifiers == ModifierKeys.Control) { search.Focus(); search.SelectAll(); }
            };
            timer.Interval = TimeSpan.FromSeconds(20);
            timer.Tick += async delegate {
                if (!IsLab && View.IsVisible && !dialog && !busy && DateTime.Now.Subtract(checkedAt).TotalSeconds >= 15) await Refresh();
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

        async void ChangePage() {
            origin.Visibility = Visible(IsLab);
            Button("Copy").Visibility = Visible(!IsLab);
            Button("Export").Visibility = Visible(diagnosis.IsChecked == true);
            Button("Rollback").Visibility = Visible(diagnosis.IsChecked == true);
            Enabled();
            if (!IsLab && snapshot != null && snapshot.source == null) { Filter(); return; }
            snapshot = null;
            stale = true;
            receipt = sentId = sentReceipt = sentAction = null;
            items.ItemsSource = null;
            search.Clear();
            Label("Summary").Text = IsLab ? OriginName + "   ·   正在核对…" : "正在核对共享对话…";
            Label("EmptyTitle").Text = "正在核对";
            Label("EmptyHint").Text = "";
            Find<StackPanel>("Empty").Visibility = Visibility.Visible;
            Find<Border>("NoticeBox").Visibility = Visibility.Collapsed;
            ShowDetail();
            Enabled();
            if (liveMode) await Refresh();
        }

        public void Present(Snapshot data) {
            if (data == null || !data.ok || data.rows == null) throw new InvalidDataException();
            if (IsLab ? data.source != Source : data.source != null) throw new InvalidDataException();
            if (IsLab) { PresentExperiments(data); return; }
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

        void PresentExperiments(Snapshot data) {
            foreach (Row row in data.rows) {
                if (row.source != Source || String.IsNullOrEmpty(row.id)) throw new InvalidDataException();
                row.state = row.badge;
                row.key = row.id;
                row.canRelease = row.canReconnect = row.canStop = false;
            }
            snapshot = data;
            checkedAt = DateTime.Now;
            stale = !data.available || data.incomplete;
            Label("Summary").Text = OriginName + "   ·   " + (data.available ? data.rows.Length + " 条记录" : "状态未知");
            Label("Notice").Text = data.message;
            Find<Border>("NoticeBox").Visibility = Visible(!String.IsNullOrEmpty(data.message));
            Filter();
            Row ack = data.rows.FirstOrDefault(r => sentReceipt != null && r.id == sentId && r.receipt == sentReceipt);
            if (ack != null) {
                receipt = ack.applied ? "已确认「" + sentAction + "」   ·   " + ack.state : "上次操作未执行。" + ack.advice;
                sentReceipt = null;
            }
            Label("Status").Text = receipt ?? (checkedAt.ToString("HH:mm:ss") + "   ·   手动刷新核对最新状态。关闭窗口不会停止实验。");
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
            if (IsLab && query.Length == 0) {
                Label("EmptyTitle").Text = stale ? "状态待核实" : "暂无登记";
                Label("EmptyHint").Text = stale ? "请检查来源后刷新。" : "这里只显示已登记的实验或调度记录。";
            }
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
            Button("OpenThread").Visibility = Visible(!IsLab && row != null && row.canOpen);
            Button("OpenThread").Content = row != null && row.state == "待审批" ? "在原对话查看审批" : "打开原对话";
            Button("Steer").Visibility = Visible(!IsLab && row != null && row.canSteer);
            Button("Reconnect").Visibility = Visible(row != null && row.canReconnect);
            Button("Release").Visibility = Visible(row != null && row.canRelease);
            foreach (string op in effects.Keys) Button(op).Visibility = Visible(CanExperiment(row, op));
            if (!IsLab) return;
            if (row == null) {
                Label("TitleText").Text = OriginName;
                Label("Details").Text = "请从左侧选择一条实验记录。";
                Label("Advice").Text = "停止对话不会自动停止实验。挂起和退出情况需按登记单独核对。";
            } else {
                string date = row.at > 0 && row.at < 4e9 ? "\n最近记录 " + new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddSeconds(row.at).ToLocalTime().ToString("MM-dd HH:mm:ss") : "";
                string checkpoint = row.checkpointAt > 0 && row.checkpointAt < 4e9 ? "\n最近核验文件检查点 " +
                    new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddSeconds(row.checkpointAt).ToLocalTime().ToString("MM-dd HH:mm:ss") : "";
                Label("Details").Text = row.project + "\n" + row.detail +
                    (String.IsNullOrEmpty(row.resources) ? "" : "\n" + row.resources) + checkpoint + date;
            }
            Label("Warning").Text = Source == "fleet" ? "科研调度只读。请分别核对本机和远端实验。" :
                "自动识别的实验仅可查看。已接入安全点的实验可操作，请刷新核对回执。";
        }

        bool CanExperiment(Row row, string op) {
            return IsLab && !stale && snapshot != null && Source != "fleet" && row != null && row.active &&
                row.source == Source && row.kind == "cooperative" && row.actions != null && row.actions.Contains(op) &&
                Regex.IsMatch(row.id ?? "", @"\A[0-9a-f]{32}\z") && Regex.IsMatch(row.target ?? "", @"\A[0-9a-f]{64}\z");
        }

        void Enabled() {
            running.IsEnabled = diagnosis.IsEnabled = experiments.IsEnabled = origin.IsEnabled = !busy && !dialog;
            foreach (string op in effects.Keys) Button(op).IsEnabled = !busy && !stale;
            Button("Refresh").IsEnabled = !busy;
            Button("Copy").IsEnabled = !stale && !busy;
            Button("Export").IsEnabled = !stale && !busy && !dialog && !IsLab;
            Button("Rollback").IsEnabled = !stale && !busy && !dialog && !IsLab && snapshot != null
                && snapshot.version == "2.22.1" && !snapshot.incomplete && snapshot.running == 0;
            foreach (string name in new[] { "Stop", "Release", "Reconnect", "OpenThread", "Steer" }) Button(name).IsEnabled = !busy && !stale;
        }

        public static string DiagnosticText(Snapshot data, DateTime observed) {
            var modes = new[] { "共享桌面", "Cockpit 共享", "普通桌面", "多个窗口", "桌面启动中", "未开桌面", "待核实", "窗口已变更", "已关闭", "待确认" };
            string version = Regex.IsMatch(data.version ?? "", @"\A\d{1,5}\.\d{1,5}\.\d{1,5}\z") ? data.version : "未知版本";
            string desktop = modes.Contains(data.desktop) ? data.desktop : "待核实";
            return String.Format("随行台 {0}   {1}\r\n{2}   服务 {3}   加载 {4}   活动 {5}   完整核对 {6}",
                version, observed.ToString("yyyy-MM-dd HH:mm:ss"), desktop,
                data.services, data.loaded, data.running, data.incomplete ? "否" : "是");
        }

        void CopySummary() {
            if (snapshot == null || stale || IsLab) return;
            try {
                Clipboard.SetText(DiagnosticText(snapshot, checkedAt));
                Label("Status").Text = "已复制脱敏摘要，不包含标题、路径、对话编号、进程号或账号。";
            } catch { Label("Status").Text = "剪贴板当前不可用，请稍后再试。"; }
        }

        void ExportSummary() {
            if (snapshot == null || stale || IsLab || dialog || busy || closing) return;
            dialog = true;
            try {
                var save = new Microsoft.Win32.SaveFileDialog {
                    Title = "导出脱敏诊断", Filter = "文本文件 (*.txt)|*.txt", DefaultExt = ".txt",
                    FileName = "RoveDock-Diagnostics-" + checkedAt.ToString("yyyyMMdd-HHmmss") + ".txt",
                    OverwritePrompt = false
                };
                if (save.ShowDialog(View) != true) return;
                using (var stream = new FileStream(save.FileName, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                using (var writer = new StreamWriter(stream, new UTF8Encoding(true))) writer.WriteLine(DiagnosticText(snapshot, checkedAt));
                Label("Status").Text = "已保存，仅包含版本、核对时间、连接状态和数量。";
            } catch { Label("Status").Text = "无法保存，请使用可写目录中的新文件名。"; }
            finally { dialog = false; }
        }

        async Task Rollback() {
            if (!Button("Rollback").IsEnabled || diagnosis.IsChecked != true || dialog || busy || closing) return;
            dialog = true;
            try {
                var file = new Microsoft.Win32.OpenFileDialog {
                    Title = "选择官方 Windows 2.22.0 安装包", Filter = "随行台 2.22.0|Codex-Remote-Windows-2.22.0.zip",
                    CheckFileExists = true, Multiselect = false
                };
                if (file.ShowDialog(View) != true || Path.GetFileName(file.FileName) != "Codex-Remote-Windows-2.22.0.zip") return;
                if (MessageBox.Show(View, "确认将 Windows 配套服务从 2.22.1 回退至 2.22.0？\n\n" +
                    "校验通过后配套服务会短暂重启。手机应用和 Codex 保持原版本，部分新功能将暂时受限。",
                    "确认回退", MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes) return;
                busy = true;
                Enabled();
                Label("Status").Text = "正在核对任务和安装包…";
                var check = await Request("list", null);
                if (check == null || !check.ok || check.incomplete || check.running != 0 || check.version != "2.22.1")
                    throw new InvalidOperationException();
                string ps = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
                var result = await Launch(ps, "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File \"" +
                    Path.Combine(root, "Install-LocalUpdate.ps1") + "\" -Rollback -Archive \"" + file.FileName + "\"", null, 120000);
                receipt = result == "" ? "已提交回退。请在手机核对电脑版本，随后打开新安装目录中的任务中心。" :
                    "未能确认回退。请核对活动安装目录、官方 ZIP、服务版本和任务状态。";
            } catch { receipt = "回退未获确认。请核对任务和版本，不会自动重试。"; }
            finally { dialog = false; busy = false; Enabled(); }
            Label("Status").Text = receipt;
        }

        async Task Refresh() {
            if (busy || closing || dialog) return;
            busy = true;
            Enabled();
            Label("Status").Text = IsLab ? "正在核对" + OriginName + "…" : "正在核对执行服务与轮次…";
            try { Present(IsLab ? await Dispatch(new { action = "experiments", request = new { op = "list", source = Source } }) : await Request("list", null)); }
            catch {
                stale = true;
                Find<StackPanel>("Empty").Visibility = snapshot == null ? Visibility.Visible : Find<StackPanel>("Empty").Visibility;
                Label("EmptyTitle").Text = "未能读取任务";
                Label("Status").Text = (receipt ?? "") + " 无法刷新，已禁用旧列表操作。请检查配套服务后重试。";
            } finally { busy = false; Enabled(); }
        }

        string AskForGuidance(Row row) {
            var editor = new Window { Owner = View, Title = "引导当前轮次", Width = 488, Height = 348,
                MinWidth = 400, MinHeight = 318, FontFamily = View.FontFamily, FontSize = 14, Background = View.Background,
                WindowStartupLocation = WindowStartupLocation.CenterOwner, ShowInTaskbar = false };
            var panel = new DockPanel { Margin = new Thickness(20) };
            editor.Content = panel;
            var heading = new TextBlock { Text = row.title, TextWrapping = TextWrapping.Wrap, FontSize = 17,
                FontWeight = FontWeights.SemiBold, MaxHeight = 52 };
            DockPanel.SetDock(heading, Dock.Top);
            panel.Children.Add(heading);
            var hint = new TextBlock { Text = row.detail + "   ·   仅发给当前轮次，状态变化时取消。", FontSize = 13,
                TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0,7,0,14) };
            DockPanel.SetDock(hint, Dock.Top);
            panel.Children.Add(hint);
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right,
                Margin = new Thickness(0,16,0,0) };
            DockPanel.SetDock(buttons, Dock.Bottom);
            panel.Children.Add(buttons);
            var cancel = new Button { Content = "取消", IsCancel = true, Style = (Style)View.FindResource(typeof(Button)) };
            var send = new Button { Content = "发送引导", IsEnabled = false, Margin = new Thickness(10,0,0,0),
                Style = (Style)View.FindResource(typeof(Button)), Background = Button("OpenThread").Background, Foreground = Button("OpenThread").Foreground };
            buttons.Children.Add(cancel);
            buttons.Children.Add(send);
            var input = new TextBox { AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, Padding = new Thickness(9),
                MaxLength = 4000, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            System.Windows.Automation.AutomationProperties.SetName(input, "引导内容");
            panel.Children.Add(input);
            input.TextChanged += delegate { send.IsEnabled = !String.IsNullOrWhiteSpace(input.Text); };
            send.Click += delegate { if (send.IsEnabled) editor.DialogResult = true; };
            editor.Loaded += delegate { input.Focus(); };
            return editor.ShowDialog() == true ? input.Text.Trim() : null;
        }

        async Task WindowAction(bool steer) {
            var row = Selected;
            if (IsLab || row == null || stale || busy || dialog || closing || (steer ? !row.canSteer : !row.canOpen)) return;
            string text = null;
            if (steer) {
                dialog = true;
                try { text = AskForGuidance(row); }
                finally { dialog = false; }
                if (String.IsNullOrWhiteSpace(text) || row != Selected || busy || stale || closing) return;
            }
            busy = true;
            Enabled();
            Label("Status").Text = "正在核对原窗口和轮次…";
            try {
                var result = await Dispatch(new { action = steer ? "steer" : "open", key = row.key, text });
                receipt = result.message;
            } catch { receipt = "电脑未确认结果，请查看原对话。不会自动重试。"; }
            finally { busy = false; stale = true; Enabled(); }
            await Refresh();
        }

        async Task Confirm(string action) {
            Row row = Selected;
            if (IsLab || row == null || stale || busy || dialog || closing) return;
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

        async Task ConfirmExperiment(string op) {
            Row row = Selected;
            if (busy || closing || dialog || !CanExperiment(row, op)) return;
            string label = (string)Button(op).Content;
            string target = OriginName + "   ·   " + row.project + "\n" + row.title + "\n" + row.detail;
            dialog = true;
            try {
                if (MessageBox.Show(View, target + "\n\n" + effects[op] + "\n不会操作对话或其他实验。", label,
                    MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return;
                if (op == "end" && MessageBox.Show(View, target + "\n\n最后确认，永久结束这次运行？", "结束实验",
                    MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes) return;
            } finally { dialog = false; }
            if (closing || busy || row != Selected || !CanExperiment(row, op)) return;
            busy = true;
            Enabled();
            sentReceipt = null;
            Label("Status").Text = "正在核对原实验并提交…";
            try {
                var reply = await Dispatch(new { action = "experiments", request = new { source = Source, row.id, row.target,
                    op, confirmed = true, endConfirmation = op == "end" ? "结束" : null } });
                receipt = reply.message;
                if (reply.ok) { sentId = row.id; sentReceipt = reply.receipt; sentAction = label; }
            } catch { receipt = "尚未收到回执。请刷新原实验核实，不会自动重试。"; }
            finally { busy = false; stale = true; Enabled(); }
            await Refresh();
        }

        Task<Snapshot> Request(string action, string key) { return Dispatch(new { action, key }); }
        async Task<Snapshot> Dispatch(object request) {
            string bin = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                @".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe");
            if (!File.Exists(bin)) bin = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"nodejs\node.exe");
            string entry = Path.Combine(root, @"apps\server\dist\task-center-cli.js");
            if (!File.Exists(bin) || !File.Exists(entry)) throw new FileNotFoundException();
            string result = await Launch(bin, "\"" + entry + "\"", json.Serialize(request), 45000);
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
            menu.Items.Add("查看对话占用", null, delegate { if (!busy && !dialog) diagnosis.IsChecked = true; Restore(); });
            menu.Items.Add("实验管理", null, delegate { if (!busy && !dialog) experiments.IsChecked = true; Restore(); });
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
