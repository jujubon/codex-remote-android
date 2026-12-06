<p align="center"><img src="apps/mobile/public/logo.svg" width="76" height="76" alt="RoveDock"></p>

<h1 align="center">RoveDock</h1>
<p align="center"><strong>Continue Codex, Antigravity, and GitHub Copilot chats and manage your Windows PC from Android.</strong></p>
<p align="center">Formerly Codex Remote</p>
<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>
<p align="center">
  <a href="https://github.com/jujubon/codex-remote-android/releases/latest"><img src="https://img.shields.io/github/v/release/jujubon/codex-remote-android?label=Release&color=4e38a4" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Android-7%2B-387954" alt="Android 7+">
  <img src="https://img.shields.io/badge/Host-Windows-2869a5" alt="Windows host">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-595667" alt="MIT license"></a>
</p>

<p align="center"><strong><a href="https://github.com/jujubon/codex-remote-android/releases/latest">Download the Android APK and Windows companion</a></strong> · <a href="#quick-start">Quick start</a> · <a href="#connect-remotely-with-cloudflare-tunnel">Connect remotely</a> · <a href="#switch-codex-accounts-with-cockpit-tools">Switch accounts</a> · <a href="#mail">Mail</a></p>

<p align="center"><img src="docs/images/app-preview.webp" alt="The Workbench, Assistants, Fitness, and Computer tabs, shown with sample data" width="840"></p>

## What you can do from your phone

Check a task's progress, answer a question, attach a screenshot, or start something new. Your assistants run on your Windows PC using the accounts already signed in there.

| Page | What you can do from your phone |
| --- | --- |
| **Workbench** | Open chats that need approval or a reply, resume recent work, see Codex 5-hour and Antigravity Gemini weekly quotas, and open To-dos or Mail. |
| **Assistants** | Switch between Codex, Antigravity, and GitHub Copilot. Handle Codex approvals and account switching, use Antigravity's CLI or desktop panel, and choose a model, resume, rename, or delete Copilot chats. |
| **Computer** | Check the connection, share files and plain text, preview received images, lock, mute, or shut down the PC, keep it awake with the screen off, mirror your phone, and install updates. |
| **Mail** | Open Mail from the Workbench or a notification. Sync CSU and QQ Mail in parallel with summaries, to-dos, and Chinese translations. Ordinary mail alerts are silent by default. Settings also let you receive only important alerts or turn them off. |
| **To-dos** | Open personal and mail to-dos from the Workbench. Check off each time on a recurring daily to-do independently, and start fresh the next day. |
| **Fitness** | Log weights and reps offline, time your rests, and review your workouts by day, week, or month. Generate training reports with Antigravity and an optional Copilot fallback. |

The bottom tabs are Workbench, Assistants, Fitness, and Computer. Swipe project, chat, and phone inbox cards for actions. Drag the handle to dismiss the model, quota, mail, and conversation sheets. The app respects the system's reduced-motion setting.

## Quick start

You'll need a phone running **Android 7.0 or later** and a Windows PC with **Codex Desktop** installed and signed in.

1. **Install both packages.** Install the APK on your phone and fully extract the Windows ZIP to a permanent folder. [Downloads](https://github.com/jujubon/codex-remote-android/releases/latest)
2. **Start the companion on the same Wi-Fi.** Run `Start.cmd` from the extracted folder. The window shows your `App address` and `Pairing token`.
3. **Pair the phone.** Open Connection Settings (`连接设置`), enter those two values, and save. You can now open an existing conversation or start a new one. The app UI currently uses Simplified Chinese.

The Windows launcher uses the Node.js runtime bundled with Codex when available. If it cannot find `node.exe`, install Node.js 22.12 or later. For Antigravity CLI chats, install and sign in to Antigravity CLI on Windows. The companion starts it on demand.

### Pair more devices with a QR code

With **1.9.0** on both devices, open `Device-Pairing.cmd` in the active Windows companion folder. Enter the server address your phone can reach and generate a one-time code that expires in five minutes. On Android, open **Connection Settings → Scan to Pair** (`扫码配对`), capture the QR code, and name the device. Match the six-digit code on both screens before approving on Windows.

Each paired device starts with read access to conversations. You can grant chat, approvals, files, and PC controls independently. Use the Windows window to change permissions, revoke individual devices, and check their operation log. Mail, Codex account switching, quota resets, and Windows companion updates stay with the owner connection. Manual pairing remains available.

## Connect remotely with Cloudflare Tunnel

The documented cross-network setup uses **Cloudflare Tunnel and a fixed HTTPS hostname**. Leave the PC awake, online, and signed in to Windows.

1. **Start tunnel mode.** Exit the foreground companion if it is running, then run `Start-Tunnel.cmd`. The companion listens at `http://127.0.0.1:8787`.
2. **Configure Cloudflare.** Add your domain to Cloudflare, create a tunnel, and follow the Windows instructions to start `cloudflared`. Add a published subdomain and set the service URL to `http://127.0.0.1:8787`. [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/)
3. **Use the fixed hostname on your phone.** Change the server address to your HTTPS hostname, for example `https://remote.example.com`, and keep your Codex Remote pairing token. Switch to mobile data and run a connection check from the Computer tab.

When disconnected, select **Reconnect** in Workbench or Computer to try the configured routes immediately. Connection details show the last successful connection. A Cloudflare tunnel managed by the Codex Remote startup watcher can switch between HTTP/2 and QUIC when the local companion responds but the tunnel remains unready. [Cloudflare transport options](https://developers.cloudflare.com/tunnel/reference/run-parameters/#protocol)

### Switch back to your local network automatically

Set your trusted Wi-Fi or hotspot to **Private** in Windows. Run `Enable-Trusted-LAN.cmd` as administrator, then restart the companion. Keep the fixed HTTPS address in the app. Once the app finds and verifies your PC on the local network, it connects directly. When you leave, it uses the fixed hostname again.

To try the local route manually, enter `http://<PC-LAN-IPv4>:18788` in the manual LAN address field. The Computer tab shows which route is in use. Hotspot connectivity depends on both devices' network settings. [Hotspots and mirroring (Chinese)](docs/phone-reader.md#手机开热点给电脑)

### Set up an independent remote backup

Optionally join the PC and phone to the same Tailscale network. With the Windows companion running in tunnel mode, run `tailscale serve --bg --https=8443 http://127.0.0.1:18790` in an administrator terminal. Add the HTTPS address it prints under **Connection settings → Backup connections → Remote backup address**. Keep your main address and pairing token. The app verifies that the backup reaches the paired PC before authenticating on it. [Tailscale Serve setup](https://tailscale.com/docs/reference/tailscale-cli/serve)

## Everyday use

- **Control your PC.** Under **Computer → Computer controls** (`电脑控制`), the top row has display and mute switches. Turn the display switch off to wake the screen. The bottom row has Lock and Shut down. Shutting down requires confirmation and disconnects the phone.

- **Pick up a Codex task.** Search projects, conversations, and messages. Open the elapsed-time row to see a turn's tool activity. Live controls in desktop-created chats depend on the available Codex Desktop connection and the session state. [Desktop connection details (Chinese)](docs/desktop-ipc.md)
- **Launch or close a desktop app.** Tap **Launch** (`启动`) in the relevant assistant tab. Green means the window is open and amber means it is opening or closing. The **⋯** next to search opens project and conversation management. For the Antigravity desktop panel, enable Remote Control on the PC and sign in to the panel with the same Google account.
- **Check your quota.** The Workbench shows Codex's remaining 5-hour quota and the Antigravity Gemini group's weekly quota. Open either card or the badge on the Assistants tab for the per-group limits and their reset times.
- **Send photos and files.** Tap **+** in a chat to take a photo or attach multiple files. The Android share sheet can also send files directly to your PC. [File transfers (Chinese)](docs/file-transfer.md)
- **See your phone on your PC.** Open phone mirroring from the Computer tab. Local mirroring uses scrcpy and wireless debugging. Android asks for permission when you start cross-network screen sharing. [Phone mirroring setup (Chinese)](docs/phone-reader.md)

### Control Clash Verge remotely

With **1.24.0** on Android and Windows, paired devices with computer-control permission can launch Clash Verge Rev, toggle the Windows system proxy or TUN, and test or switch nodes in manual selector groups under **Computer → Proxy control**. Keep Windows signed in and the companion reachable.

The companion uses Mihomo's local Windows named pipe. A fresh authenticated connection from the phone confirms a network change. If verification times out, Windows attempts to restore the prior setting. System proxy and TUN changes apply to the running session. Restarting Clash Verge or reloading its profile can reapply desktop settings. Proxy Guard, PAC, and policy-managed system proxy configurations require changes on the PC.

## Switch Codex accounts with Cockpit Tools

1. Open **Cockpit Tools 1.5.3 or later** under the same Windows user as the companion. Enable its local WebSocket service and add your Codex accounts in Cockpit. [Get Cockpit Tools](https://github.com/jlcodes99/cockpit-tools/releases/latest)
2. Update Android and the Windows companion to **Codex Remote 1.1.1 or later**. Open the usage ring in the **Codex** tab to compare each account's remaining quota and reset times. You can refresh accounts individually. Finish running Codex tasks, then tap **Use** (`选用`) on the account you want and confirm.
3. After Cockpit confirms the switch, the Windows companion reloads the phone's Codex connection and opens Codex Desktop. The sheet reports account verification and desktop launch separately. If Windows hasn't confirmed a window, tap **Launch** (`启动`) in the Codex tab. Check workspaces that share an email address on the PC.

Starting with **1.6.11** on both devices, tap **Launch Cockpit and load accounts** (`启动 Cockpit 并读取账号`) if Cockpit Tools has exited. The companion opens the installed Windows app and waits for its local WebSocket before loading accounts. If Cockpit exits after you pick an account, confirming the switch starts it again. Enable WebSocket and add accounts on Windows during first-time setup.

Cockpit manages account credentials on Windows. The phone receives masked labels, plans, quotas, and operation status. The companion connects to Cockpit over loopback. Keep Cockpit's WebSocket port local.

## GitHub Copilot

Update Android and the Windows x64 companion to **1.19.0** or later. The Windows package bundles the Copilot runtime, and your phone can resume chats whenever the companion is online.

1. Register a GitHub OAuth app, enable **Device Flow**, and leave **Expire user access tokens** checked. Authorization runs on GitHub's device page. [Register a GitHub OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
2. Put the public **Client ID** on one line in `copilot/client-id.txt` inside the Windows data directory. The default directory is `%LOCALAPPDATA%\CodexMobileRemote`. You can also set `CMR_COPILOT_CLIENT_ID`. Restart the companion to load the setting.
3. On the primary paired device, open **Assistants → Copilot → Connect GitHub**. Copy the device code and authorize on GitHub. Windows encrypts the credentials and refreshes them when needed. Reopen Copilot to resume your connection.

Copilot supports quota display, model selection, text chat, stopping a reply, and managing conversations. The model picker shows the models and Auto modes GitHub makes available to your account. Project labels help organize conversations. GitHub applies usage to your account's Copilot plan.

## Training log

Open **Fitness** in the bottom navigation or start with it from the connection setup screen. **Today** shows the day's plan in the chest, back, shoulders, legs, and rest cycle, then shows what you trained after saving a session. You can also pick a workout manually. All built-in exercises start with four sets, including hanging leg raises. Records are stored on the current phone.

Open the top-right settings button in **Fitness** to export a passphrase-encrypted backup of saved workouts, templates, profile, and measurements. The main paired device can store the latest encrypted backup on Windows. Restore previews new entries and skips duplicate sessions and dates. Add the **RoveDock Today** widget from the Android launcher for quick access to scheduled to-dos and today's workout.

Open **Fitness → Analysis → Progress Photos** to select individual photos, every photo from the current angle, or the full timeline across all angles. Photos are encrypted on the phone. After you confirm, Antigravity, GitHub Copilot, or local Ollama can analyze the photos in date order and combine the results into one report.

Edit a template or start a workout from **Today**. Mark a set complete to start a rest timer. Adjust it by 30 seconds or skip it. Enable Android notifications and exact alarms for lock-screen reminders. **Calendar** shows individual sets. **Analysis** opens on today's workout and compares exercises with the latest earlier record for the same exercise and load type. Week and month views compare the elapsed days with the equivalent part of the previous period.

Open **Training Profile** from **Analysis** to set a training goal and start month. Record weight or waist circumference by date. Week and month views show the averages, sample counts, and comparisons where available. Profile details and raw measurements stay on your phone. Opting in lets automatic reports use your goal, training experience, and period measurement summaries.

Enable automatic analysis on the **Analysis** tab. The primary paired device can enable GitHub Copilot as a fallback when Antigravity is unavailable or out of quota. Use the GitHub account already connected under **Assistants → Copilot**. The Windows companion saves each report and reuses it for the same training data. Workout records and templates stay on the phone.

## Mail

1. **Get mailbox credentials.** Create a mail client password in CSU webmail. For QQ Mail, enable IMAP and generate an authorization code. [CSU webmail](https://mail.csu.edu.cn/) · [QQ Mail](https://mail.qq.com/)
2. **Add the account on Windows.** Run `Set-CampusMail.cmd -Provider csu` or `Set-CampusMail.cmd -Provider qq` from the active Windows companion folder. Enter the full address and the client password or authorization code when prompted. Use `-Address` when adding another account from the same provider. Windows encrypts the credentials for your user. The cache defaults to the `mail` subfolder of the configured update directory. Use `-DataDirectory` to choose a different location.
3. **Open Mail on Android.** Tap the mailbox name at the top to switch inboxes. Each account first imports up to 20 recent messages and then syncs independently in the background. On reconnect, the app can deliver eligible notifications from the past 24 hours.

Open Mail settings to choose a provider and manage priority contacts for the selected account. Automatic mode tries Antigravity first, then GitHub Copilot when needed. You can also choose one service. The selected service receives the subject and relevant text for summaries, importance, to-dos, and Chinese translations. Mail credentials and attachments stay on the PC.

Starting with Windows companion **1.6.0**, analysis uses **Gemini 4 Hydrogen (High)** first and switches to **Claude Opus 4.6 (Thinking)** when Gemini reports a quota limit. The companion retries Gemini after about 15 minutes. If both groups are limited, mail keeps syncing and analysis resumes later. [1.6.0 release notes](docs/releases.md#160)

For local processing, install an Ollama model and run `Set-CampusMail.cmd -Address you@example.com -Model model-name`. Press Enter at the client password prompt to reuse your saved credentials, then choose the local model in Mail settings on Android. [Ollama local-only mode](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)

Routine and promotional messages stay in your inbox. Important mail can notify you, and explicit action requests appear under **Workbench → Shortcuts → To-dos**. Open a message to switch between the original and its Chinese translation, adjust its classification, or complete or snooze a to-do. Run `Set-CampusMail.cmd -Address you@example.com -Disconnect` to stop syncing that account.

## To-dos

Open **Workbench → Shortcuts → To-dos** to see AI-generated tasks across your mailboxes. Review AI suggestions before adding them to your active list. Create personal to-dos offline, with either one-time or daily Android reminders. A daily to-do can have multiple reminder times. Swipe left to delete with confirmation. Removing an email to-do keeps the source message in the inbox.

## Background operation and updates

- **Recover missed Codex notifications.** With 1.8.0 on both devices and Android background notifications enabled, the phone can recover Codex results that the Windows companion recorded in the past 24 hours. Each result notifies once. [Background notifications (Chinese)](docs/android-background.md)
- **Check compatibility and manage local data.** The Connection Status card on the Computer tab reports Codex App Server and desktop protocol status separately. In **Connection Settings → Local Data**, choose Forget Connection to keep cached history or Clear Local Remote Data to remove cached history and drafts from the phone.
- **Start at Windows sign-in.** Run `Enable-Autostart.cmd` after pairing to run the companion as a background scheduled task. A standalone Cloudflare connector runs as its own service. A tunnel configured for Codex Remote to manage starts with the companion. Use `Disable-Autostart.cmd` to turn off the companion's sign-in launch.
- **Update Android in the app.** A cold start checks for updates quietly. When an update is available, you can install it or defer it. You can also expand **Version & Updates** on the **Computer** tab to check manually. The app verifies the APK and Android asks you to confirm installation. After installation succeeds, the app removes the installer from its update cache.
- **Update Windows from your phone.** The background updater downloads and extracts the Windows package in the configured update directory and removes the temporary ZIP afterward. It restores the previous version if startup fails. Starting in 1.1.3, new background setups use `companion-updates` under the extracted package by default. Your phone reconnects with the same pairing token. [Release history (Chinese)](docs/releases.md)

| Symptom | Check |
| --- | --- |
| The phone can't connect on the same Wi-Fi | Check the `App address`. If it only shows `127.0.0.1`, use `Start.cmd` for local access or connect through your fixed HTTPS hostname. |
| The hostname is unreachable | Check the tunnel in Cloudflare and make sure the Windows companion is running. Open `/health` on your hostname to see whether it responds. |
| The hostname responds, but the app is offline | Check that the phone has the Codex Remote pairing token, then run a connection check in the Computer tab. |

<details>
<summary>Choose where files are saved</summary>

Set the sharing and chat attachment directories in `%LOCALAPPDATA%\CodexMobileRemote\device-tools.json` on Windows. Use a local filesystem that supports hard links, such as NTFS. Restart the companion after changing the chat attachment directory.

```json
{
  "receiveFolder": "D:\\PhoneDrop\\Shared files",
  "chatAttachmentFolder": "D:\\PhoneDrop\\Chat attachments",
  "autoOpen": false
}
```

</details>

## Build from source

Use Windows PowerShell with Git, Git LFS, Node.js 22.12+, JDK 21, and Android SDK Platform 36. Set `JAVA_HOME` and `ANDROID_HOME` for Android builds.

```powershell
git clone https://github.com/jujubon/codex-remote-android.git
cd codex-remote-android
git lfs pull
npm.cmd ci
npm.cmd run build
npm.cmd test
```

Build a debug APK with `npm.cmd run android:apk -w @codex-mobile/mobile`. Android requires matching signing certificates when upgrading an installed app. To package the Windows companion, extract the Windows x64 Python 3.13 embeddable distribution, then pass its folder to the packaging script.

```powershell
.\windows\Package-Host.ps1 -PythonDirectory 'C:\tools\python-embed'
```

## Credits and license

Codex Remote is a community project based on CodexRemote. Its Windows desktop adapter draws on parts of Codex-QQ. The project uses the MIT license. [CodexRemote](https://github.com/qy1603429908/CodexRemote) · [Codex-QQ](https://github.com/IIMovoMII/Codex-QQ) · [MIT license](LICENSE) · [Windows adapter license](apps/server/windows/native/LICENSE)
