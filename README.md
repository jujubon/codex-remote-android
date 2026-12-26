<p align="center"><img src="apps/mobile/public/logo.svg" width="76" height="76" alt="RoveDock"></p>

<h1 align="center">RoveDock · 随行台</h1>
<p align="center"><strong>在 Android 上继续 Codex、Antigravity 和 GitHub Copilot 对话，随时管理你的 Windows 电脑。</strong></p>
<p align="center">原 Codex Remote</p>
<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>
<p align="center">
  <a href="https://github.com/jujubon/codex-remote-android/releases/latest"><img src="https://img.shields.io/github/v/release/jujubon/codex-remote-android?label=Release&color=4e38a4" alt="最新版"></a>
  <img src="https://img.shields.io/badge/Android-7%2B-387954" alt="Android 7+">
  <img src="https://img.shields.io/badge/Host-Windows-2869a5" alt="Windows 主机">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-595667" alt="MIT 许可证"></a>
</p>

<p align="center"><strong><a href="https://github.com/jujubon/codex-remote-android/releases/latest">下载 APK 和 Windows 配套服务</a></strong> · <a href="#快速开始">快速开始</a> · <a href="#异地连接使用-cloudflare-tunnel">异地连接</a> · <a href="#cockpit-tools-切换-codex-账号">切换账号</a> · <a href="#邮箱">邮箱</a></p>

<p align="center"><img src="docs/images/app-preview.webp" alt="工作台、助手、健身和电脑页面，使用演示数据" width="840"></p>

## 手机上能做什么

在电脑开始的任务，可以从手机看进度、回复提问、补发截图。也可以直接发起新任务。助手在你的 Windows 电脑上执行，沿用已登录的账号。

| 页面 | 你可以在手机上做什么 |
| --- | --- |
| **工作台** | 处理审批、回复、到点的个人待办和邮件待办，继续最近的助手对话，包括 Copilot。「全部对话」支持按助手、项目、日期、状态或收藏查找。通知中心按对话分组。Codex 小环按 Pro / Plus 显示周或 5 小时剩余，工作台同时展示 Antigravity 和 Copilot。 |
| **助手** | 在 Codex、Antigravity 和 GitHub Copilot 之间切换。Codex 支持审批、回复提问和切号。Antigravity 支持 CLI 对话及官方桌面远程面板。Copilot 支持查看额度、选择可用模型、文字续聊与管理对话。三种助手都支持在已载入的消息中查找、收藏、生成带来源的个人待办或选段交给另一助手复核，发送前可编辑。 |
| **电脑** | 自检连接、互传文件和剪贴板、锁屏、熄屏挂机、静音与关机，也可预览收件箱图片、使用手机阅读窗和安装更新。 |
| **邮件** | 从工作台或通知进入。支持学校和 QQ 邮箱并行同步、AI 摘要、待办与中文翻译。重要邮件支持后台横幅，普通邮件默认静默。通知方式可在邮箱设置中调整。 |
| **待办** | 在工作台统一查看个人和邮件待办。每天重复的个人待办可设置多个时间，各时间点可独立勾选，第二天自动重置。 |
| **健身** | 离线记录重量、次数和组歇，按日历回顾。按日、周、月查看统计，支持自动分析并可启用 Copilot 后备。 |

底部导航包含工作台、助手、健身和电脑。项目、对话和手机收件箱卡片可横滑查看操作。模型、额度、邮件和对话操作等抽屉可拖住顶部把手下拉关闭。应用遵循系统的减少动态效果设置。

## 快速开始

准备一部 **Android 7.0 或以上**的手机和一台已安装并登录 **Codex Desktop** 的 Windows 电脑。

1. **安装两端。** 手机上安装 APK，Windows 上把 ZIP 完整解压到固定目录。[下载最新版](https://github.com/jujubon/codex-remote-android/releases/latest)
2. **同一 Wi-Fi 下启动服务。** 双击解压目录里的 `Start.cmd`，窗口会显示 `App address` 和 `Pairing token`。
3. **在手机配对。** 打开「连接设置」，分别填入服务器地址和配对令牌，点「保存并连接」。打开已有对话或点「新聊天」即可。

Windows 启动器优先使用 Codex 附带的 Node.js。提示找不到 `node.exe` 时，可安装 Node.js 22.12 或以上再启动。Antigravity 的 CLI 对话需要在 Windows 上安装并登录 Antigravity CLI，手机发任务时会自动启动 CLI。

### 扫码配对更多设备

双端更新到 **1.9.0** 后，在当前 Windows 配套服务目录双击 `Device-Pairing.cmd`。选择手机可以访问的服务器地址，生成 5 分钟有效的一次性二维码。在手机「连接设置 → 扫码配对」拍摄二维码，提交带名称的配对申请。核对两端显示的 6 位号码后，在电脑上确认。

设备默认可以查看对话。可单独授权聊天、审批、文件或电脑控制。Windows 的「已配对设备」可修改权限或撤销单台手机或平板，「操作日志」可查看各设备提交的操作。邮件、Codex 切号、额度重置和 Windows 配套服务更新仍由主连接管理。旧版手动连接可以继续使用。

## 更新与本地恢复

在「电脑」页检查更新。手机和 Windows 服务都升级到 1.35.0 后，可在后续更新的下载进度条右侧点「×」单独取消手机或电脑更新。交给 Android 安装器后请在系统内决定，电脑开始解压后无法取消。工作台可查看待处理、运行中和最近对话，点额度卡查看刷新时间。Codex 项目菜单可置顶，搜索旁可按项目、日期或失败状态筛选。

若自动下载受阻，可从正式发布页面获取 Windows ZIP 并核对该附件的 SHA-256。已启用自动启停、运行中的 Windows 服务支持从本机安装。在可信的配套服务目录中使用 PowerShell 运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install-LocalUpdate.ps1 -Archive "所下载的 ZIP 路径" -Sha256 "发布页的 64 位摘要"`。追加 `-VerifyOnly` 只做校验。此入口沿用手机更新的忙碌保护和版本检查。

在工作台「备份与恢复」选择要导出的分类。备忘录和身材记录包含照片，需主动勾选。请保管全部加密分卷和口令。恢复时逐份预览并确认，已有记录不覆盖。导出不含账号、聊天草稿和密码箱。密码箱请在独立验证后备份。原健身备份文件请从健身页导入。

## 在手机上引导或停止桌面任务

1.31.1 支持从原来的 ChatGPT 桌面快捷方式启动共享模式。Windows 开启随行台自动启停后，在当前配套服务目录用 Windows PowerShell 运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Set-CodexShortcut.ps1` 即可启用。仅处理已核实的 ChatGPT.lnk，保留原件。加上 `-Restore` 可恢复。开始菜单和任务栏不变。

1. 已打开 Codex 时，点击图标只唤起原窗口。请等任务结束并正常退出，下次从桌面图标启动时会先尝试共享。也可直接运行 Windows 包里的 `Start-SharedCodex.cmd`。
2. 在桌面打开对话并启动任务，在随行台同一对话核对当前任务后选择「引导当前」或「停止」。手机断线后，电脑继续运行。若结果未确认，先刷新查看，避免重复操作。
3. 共享服务启动失败、安装目录失效或运行环境不兼容时，桌面图标自动使用备份的原快捷方式。若窗口已启动但未确认共享连接，则保留窗口，随行台沿用原桌面跟随，下次完全退出后优先按普通模式启动一次。开始菜单始终可用作原入口。

### 在 Cockpit Tools 切号后启动共享模式

Windows 配套服务 1.31.6 支持 Cockpit Tools 1.6.6 的两个默认桌面切换入口。先启用上面的原图标共享启动，在配套服务目录运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Set-CockpitShared.ps1` 并让 Cockpit 重新加载设置。脚本使用 Cockpit 的「切换后重启指定应用」选项，关闭重复的默认启动，保留原 Codex 程序路径、自动切号偏好和其他配置。已有指定应用时会退出。还原可在同一命令后加 `-Restore`，如还要还原桌面图标，请先还原 Cockpit 配置。

- 点账号预览中的「切换」，Cockpit 切号成功后自动调用随行台启动器。手机切号会等待这个窗口出现，仅在确认没有运行实例或启动器时才尝试原入口。共享启动失败按桌面图标的规则回退。
- 要同时启用「切换并启动」，请在当前 Windows 配套服务安装目录运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Set-CockpitDesktopCli.ps1`，完整退出并重开 Cockpit Tools。脚本只设置当前用户的 `COCKPIT_CODEX_DESKTOP_CLI_PATH`，已有其他适配器时会停止。还原时在同一命令后加 `-Restore` 并重开 Cockpit。若要撤销全部联动，再还原上面的切换设置。
- 「切换并启动」由 Cockpit 按原设置打开官方桌面。适配器保留启动参数和代理设置，转发桌面请求到同一个共享服务，其他 CLI 调用和登录准备仍使用原程序。共享启动失败时，在读取首条请求前回退到原生连接。已发出的操作不会自动重发。已打开的普通窗口不会被接管，下一次启动生效。多开实例、CLI 模式不接入。
- 「切换」保留指定应用入口，启用适配器后优先使用 Cockpit 识别的默认桌面目录。若存在进程专用代理设置，保留原有别名启动方式以继承代理。切换前请保存草稿。原先的别名窗口和默认窗口若同时存在，请先在电脑上确认任务状态并正常退出多余实例。
- 手机和电脑均更新至 1.31.5 后，主设备在切号弹窗点「立即切换」即可在有任务时切号。请先保存草稿。随行台核实共享桌面身份并请求关闭窗口，若只剩托盘，复核身份且确认无可见窗口或确认框后，仅结束随行台启动的旧桌面主进程。确认退出后才向 Cockpit 发出一次切号请求。多实例、归属不明、正在更新服务或已有切号请求时不会继续。
- 旧共享执行服务在任务仍活动时保留。新窗口使用新账号，旧任务不会自动迁移，可能中断或暂时无法控制，未保存的草稿可能丢失。手机托管任务仍在运行时，配套服务会推迟重新载入登录状态和额度。旧版手机仍需等待空闲。
- 普通模式和直接在电脑上切号的退出行为仍由 Cockpit 控制。随行台不会因手机断线自动切号或停止任务。已启用共享图标的电脑可在更新后的安装目录再次运行 `Set-CodexShortcut.ps1` 更新启动器。

共享服务仅接受本机连接。正在由其他服务执行的轮次无法直接接管。普通模式下，引导和停止仍取决于当前连接的控制能力。

## 可选的 EMQX 智能选路

从 1.28.1 起，可在 Android 配置 EMQX，保留原服务器地址和配对令牌。默认关闭，只适用于 Windows 隧道模式（本机监听 127.0.0.1）。电脑关机或服务退出时，这条线路也无法接通。

1. 使用专用 EMQX Serverless 部署，保持消费限额为 0。电脑账号 `rovedock-pc` 发布 `rovedock/v1/pc/#`、订阅 `rovedock/v1/mobile/#`。手机账号 `rovedock-mobile` 权限相反。拒绝其他发布和订阅。使用不同密码。
2. 在运行配套服务的 Windows 用户下，打开新版目录的 `Set-EMQX.cmd`，填完整部署域名和电脑账号密码。服务每 10 秒读取一次配置。密码由 Windows DPAPI 保护。要停用时再次运行并输入 `OFF`。
3. 在手机的「连接设置 → 备用连接」中填写相同域名和手机账号密码，保存。域名不带协议、端口或路径。密码由 Android Keystore 加密保存，换配对令牌时需要重新输入。清空域名并保存可关闭。
4. 手机关闭 Wi-Fi，使用 5G 打开「电脑 → 连接详情 → 独立测速」。测试另建一次连接，验证电脑身份并测量 5 轮往返，不切换当前线路。若超时，请检查电脑服务、两端时间、账号权限及网络能否访问 TLS 8883。「测速并优化」会比较允许的线路，可能导致切线。

连接偏好有智能选择、速度优先、节省额度、仅原有线路、仅 EMQX（测试）。前台在确认可用的局域网和远程入口间选路，优先使用局域网。智能模式下，低用量时需要 EMQX 快至少 100 ms 且延迟至少降低 30% 才优先选用。节省模式仅在原线路无法建立时尝试 EMQX。后台通知服务优先走原线路，遵守两种仅用指定线路的设置。仅 EMQX 用于测试消息通道，不影响其他 HTTP 功能。

电脑按收发的数据及协议开销估算本月流量，计入双向转发，不读取云端账单。超过 50% 或预计提前耗尽时提高切换门槛。达到 75% 后优先原线路，90% 起自动选路仅在原线路不可用时使用 EMQX，95% 起进一步缩小近期历史加载量。手动测速和强制测试仍会使用流量。估算不含其他客户端的独立流量，不能作为计费限额。

两端使用系统或运行时信任的证书验证服务，利用配对信息认证并加密消息。云端仍可看到主题、通信时间和流量。每个连接都使用独立会话，流量会计入云端额度。测速结果不代表持续可用性。

EMQX 支持原有 WebSocket 消息、审批和后台事件，以及电脑状态、额度、静音、熄屏、锁定和部分代理操作。批量加载较早历史、附件、投屏、更新、关机、切换代理节点和其他未接入的 HTTP 功能仍走原线路。断线后不自动重发未确认的操作。

## 异地连接使用 Cloudflare Tunnel

本项目日常跨网使用 **Cloudflare Tunnel + 固定 HTTPS 域名**。电脑保持联网、唤醒并登录 Windows，手机切到移动数据后也能连接。

1. **在 Windows 启动隧道模式。** 先退出前台运行的 `Start.cmd`，再双击 `Start-Tunnel.cmd`，配套服务会监听 `http://127.0.0.1:8787`。
2. **配置 Cloudflare。** 先将你的域名添加到 Cloudflare，再在控制台创建 Tunnel，按 Windows 安装指引启动 `cloudflared`。为隧道添加一个公开子域名，服务地址设为 `http://127.0.0.1:8787`。[Cloudflare Tunnel 官方设置指南](https://developers.cloudflare.com/tunnel/get-started/)
3. **在手机使用固定地址。** 在「连接设置」把服务器地址改成你的 HTTPS 域名，例如 `https://remote.example.com`，配对继续使用 Codex Remote 生成的令牌。可切到移动数据，在「电脑 → 连接状态」做一次连接自检。

断线时，可以点工作台或电脑页的「重新连接」来立即尝试所有已配置的路线。「连接详情」会显示上次连通时间。配套服务正常、托管隧道连续报告零条可用连接时，Windows 端会尝试切换 HTTP/2 和 QUIC。连续失败时也会尝试自动模式，切换最短间隔从 90 秒逐步增加到 5 分钟，稳定连接两分钟后恢复初始策略。仅查询状态超时不会触发切换。[Cloudflare 传输协议](https://developers.cloudflare.com/tunnel/reference/run-parameters/#protocol)

### 在电脑上继续手机对话

桌面对话中的结构化问题可以在手机上选答或填写文字。同一卡片有多道问题时，全部填写后一起提交。发送失败时请先在电脑核对，避免重复回答。命令、文件和权限审批仍走各自的确认流程。

聊天中，定时任务以摘要卡片显示，复制时只取正文。公式支持行内和独立排版，长公式可以横向滑动，复制整条消息时保留 LaTeX 源码。电脑页的「代理控制」入口对有电脑控制权限的设备常驻显示。

手机新建 Codex 对话优先使用已打开的电脑客户端，由桌面管理首轮和模型。若提交前无法确认桌面能力或项目，则由配套服务托管。提交后没有收到回执时，请先查看原项目列表，系统不会自动重复提交。

手机托管的对话在任务和队列结束后自动释放。也可进入「对话设置 → 转到电脑继续」打开原对话。若桌面未确认打开，请在电脑端手动选择原对话。执行中、等待审批或正在压缩上下文时不会强制移交。Android 后台服务在线时，待确认事项持续 5 分钟会再提醒一次，沿用原通知渠道。

「电脑 → 连接详情」可分别检查 Windows 配套服务和对话通道。「通知自检」可以核对通知权限、精确定时和后台服务。点击「20 秒锁屏测试」后锁屏，即可用个人待办渠道验证本机提醒。

### 回到 Wi-Fi 时自动直连

使用远程隧道在后台启动时，Windows 配套服务会核对当前网卡、网络类型和现有防火墙规则。当新版 Node 的路径变化，且无法确认局域网 TCP 和 UDP 18788 均已获准时，本次启动仅使用隧道，跳过局域网直连与发现。此检查不修改防火墙。已有的专用网络直连规则可以跨 Node 版本使用。更改规则或网络类型后重启配套服务重新检查。

把电脑上的可信 Wi-Fi 或手机热点设为 Windows「专用网络」，再以管理员身份运行一次 `Enable-Trusted-LAN.cmd`，然后重启 Windows 配套服务。手机保留固定 HTTPS 域名，找到并验证同一网络上的电脑后会自动直连，切回移动数据时再使用固定域名。

想手动验证局域网，可在手机的「手动局域网地址」填写 `http://<电脑的局域网 IPv4>:18788`。连接成功后，「电脑」页会显示「局域网直连」。热点的发现和可达性取决于 Android 与 Windows 的网络设置。[手机热点和阅读窗说明](docs/phone-reader.md#手机开热点给电脑)

### 配置独立的外网备用连接

可选把电脑和手机加入同一个 Tailscale 私网。让 Windows 配套服务以隧道模式运行，在管理员终端执行 `tailscale serve --bg --https=8443 http://127.0.0.1:18790`，将终端显示的 HTTPS 地址填入「连接设置 → 备用连接 → 备用远程地址」。保留原来的主地址和配对令牌。App 在通过备用入口鉴权前会验证该入口指向同一台电脑。设置完成后，可在移动数据下验证备用路线。[Tailscale Serve 设置](https://tailscale.com/docs/reference/tailscale-cli/serve)

## 常用操作

- **控制电脑。** 「电脑 → 电脑控制」上排是熄屏挂机和静音开关，下排是锁定与关机。关闭熄屏开关会重新点亮显示器，静音开关控制默认音频输出。关机需要再次确认，Windows 关机后手机连接会断开。

- **离开电脑后继续任务。** 手机上可以搜索项目、对话和消息。点「用时」展开执行过程，向上翻历史时暂停自动跟随，点「回到最新」继续看。Windows 上，桌面推送不可用时，配套服务会在检测到当前会话文件变化后向 Codex 读取最新进度。没有收到变化通知时仍定时补读，桌面暂时不可用时从历史补同步。在「电脑 → 连接详情」可查看当前方式。引导、中断和审批仍取决于桌面会话能力。[桌面连接说明](docs/desktop-ipc.md)
- **启动或关闭两位助手的桌面。** 在各自的页面点「启动」。绿点表示窗口已打开，橙点表示正在启停。搜索框旁的「⋯」可管理项目和对话。Antigravity 的「进入桌面对话」需要在桌面设置中启用 Remote Control，并在官方面板使用同一 Google 账号。
- **查看额度。** 工作台显示 Codex 5 小时剩余额度和 Antigravity Gemini 周剩余额度。点开额度卡或助手页的圆环，可查看分组额度和重置时间。
- **发截图和文件。** 点聊天输入框的「＋」可现场拍照或选择多个文件。也可从 Android 分享菜单选「发送到电脑」。[文件传输说明](docs/file-transfer.md)
- **用电脑看手机。** 在「电脑 → 手机投屏」选择本地 Wi-Fi 或跨网方式。本地投屏需配对 scrcpy，跨网共享由 Android 确认。电脑端翻页的权限和步骤见阅读窗说明。[手机阅读窗说明](docs/phone-reader.md)

### 密码箱

从「工作台 → 备忘录 → 密码箱」进入。可星标常用记录、按名称和账号组合搜索、长按编辑或直接复制。支持的手机可在人脸验证通过后直接进入。详见[密码箱与加密备份](docs/private-notes.md#密码箱)。

### 远程控制 Clash Verge

有电脑控制权限的设备可在「电脑 → 代理控制」启动 Clash Verge Rev、开关系统代理和 TUN、切换电脑已有的订阅，或测速并切换手动选择组里的节点。Windows 需要保持登录，手机先通过现有连接连到配套服务。

配套服务通过 Clash Verge 桌面托盘操作开关和订阅，菜单可能短暂出现。桌面菜单不可用、版本或语言不匹配时可能无法操作。订阅只显示已有的唯一名称，疑似敏感名称用编号代替，不传订阅地址。系统代理、TUN 和订阅分别回读 Windows 代理、Mihomo 内核和本地选中配置。更改后需要原设备建立新连接确认，40 秒内未通过验证时电脑尝试恢复原设置。启用代理守卫、使用 PAC 或由系统策略管理的系统代理需要在电脑上调整。

## Cockpit Tools 切换 Codex 账号

1. 在同一个 Windows 用户下打开 **Cockpit Tools 1.5.3 或更新版本**，启用它的本地 WebSocket 服务，并在 Cockpit 中添加 Codex 账号。[Cockpit Tools 下载](https://github.com/jlcodes99/cockpit-tools/releases/latest)
2. 双端更新到 **Codex Remote 1.1.1 或更新版本**。在手机「Codex → 额度圆环 → Codex 账号」比较各账号的剩余额度与重置时间，也可以单独刷新。结束正在运行的 Codex 任务后，点目标账号的「选用」并确认。
3. Cockpit 确认切换后，Windows 配套服务会重新载入手机的 Codex 连接，并自动打开 Codex Desktop。界面分别显示账号验证和桌面启动结果。若桌面暂未确认打开，可在 Codex 首页点「启动」。相同邮箱的多个工作区需要在电脑上核对。

双端更新到 **1.6.11** 后，如果 Cockpit Tools 已退出，可在手机的账号区点「启动 Cockpit 并读取账号」。配套服务会启动 Windows 已安装的 Cockpit Tools，等本地 WebSocket 就绪后加载账号。若选好账号后 Cockpit 才退出，确认切换时也会重新启动它。首次启用 WebSocket 和添加账号在电脑上完成。

账号凭据由 Cockpit 在电脑上管理。手机收到脱敏标签、套餐、额度和操作状态。配套服务通过本机回环地址访问 Cockpit 的自动化接口，Cockpit 的 WebSocket 端口应留在本机。

## GitHub Copilot

更新手机和 Windows x64 配套服务到 **1.19.0** 或更新版本。Windows 包带有 Copilot 运行时。只要电脑配套服务在线，就可以从手机续聊。

1. 在 GitHub 创建 OAuth App，打开 **Enable Device Flow**，保留 **Expire user access tokens**。设备授权使用 GitHub 官方页面。[创建 OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
2. 将公开的 **Client ID** 写入 Windows 服务数据目录的 `copilot/client-id.txt`，文件只有一行。默认数据目录是 `%LOCALAPPDATA%\CodexMobileRemote`。也可以设置 `CMR_COPILOT_CLIENT_ID`。重启配套服务后生效。
3. 在主配对设备打开 **助手 → Copilot → 连接 GitHub**，复制设备码并在 GitHub 授权。Windows 保存加密凭证，并在需要时刷新。之后回到 Copilot 页面即可恢复账号。

目前支持「自动」模型、额度、文字聊天、停止和续聊。归属项目用于整理列表，聊天内容由你主动发送。额度按 GitHub 账号的套餐计算。

## 训练记录

打开底栏「健身」。初次安装也可以从连接设置点「先使用健身记录」。「今天」按胸、背、肩、腿、休息的顺序显示当天计划，完成后显示实际练过的部位。可以手动选部位安排加练。内置模板每项动作默认四组，包括悬垂举腿。记录保存在当前手机上。

点「健身」右上角进入「健身备份与恢复」。可用独立口令加密导出已完成训练、训练模板、档案和身体测量，或在主配对设备连接后把最近一份加密备份保存到电脑的数据目录。恢复前会预览新增记录，跳过重复场次和同日测量。备份口令由自己保管。长按 Android 桌面，在小组件列表添加「随行台 · 今天」可查看训练与个人定时待办。

在「健身 → 分析 → 身材记录」可手选照片、选中当前角度全部照片或对比所有角度。确认后可通过 Antigravity、GitHub Copilot 或本地 Ollama 分批分析并生成汇总。照片在手机上加密保存。详见[照片分析设置](docs/private-notes.md#可选的照片-ai-分析)。

在「今天」编辑模板或开始训练。每组点「完成」后开始组歇，可加减 30 秒或跳过。需要锁屏提醒时，在训练页允许通知，并按系统提示允许精确定时。训练结束后可在「日历」查看逐组记录。「分析」默认显示今天，按同动作、同负重方式与此前最近一次记录对照。也可以切到周或月，按已经过的日期对照上一期。

在「健身 → 分析 → 身材记录」可按日期记录体重、腰围、臂围和胸围，并查看或对比同角度的照片。

「综合分析」按可对照的动作展示进步、回落、持平或证据不足。训练档案允许授权分享目标和测量摘要。确认照片对比时默认勾选在手机加密保存最近一次文字观察，可取消。日、周、月报告引用本期或截至期末近 30 天的观察，不重复上传照片。开启自动分析后随报告使用已授权的分析服务。可在分析页移除观察，编辑或删除来源记录也会使观察失效。已生成的报告保存在 Windows 配套服务的数据目录。

在「分析 → 训练档案」填写训练目标、起始月份等资料。用「记体重／腰围」按日期记录任一项。周月视图显示本期均值、样本数和可用的上期对照。档案和测量原始记录保存在手机。开启并保存「用于 AI 分析」后，自动报告可以使用目标、训练经验和周月测量摘要。

开启「分析」页的自动分析后，App 会优先使用 Antigravity。主配对设备可启用 Copilot 后备，在 Antigravity 额度受限或服务不可用时使用「助手 → Copilot」已登录的 GitHub 账号。报告保存在 Windows 配套服务中，同一份训练统计会复用已有报告。训练记录与模板保存在手机。

## 邮箱

1. **获取邮箱授权。** 在中南大学网页邮箱的「个人信息 → 邮箱密码」生成客户端专用密码。在 QQ 邮箱设置中启用 IMAP 并生成授权码。 [中南大学邮箱](https://mail.csu.edu.cn/) · [QQ 邮箱](https://mail.qq.com/)
2. **在电脑添加账号。** 在当前使用的 Windows 配套服务目录运行 `Set-CampusMail.cmd -Provider csu` 或 `Set-CampusMail.cmd -Provider qq`，按提示输入完整地址和专用密码或授权码。添加同类的另一个账号时，可通过 `-Address` 指定完整地址。Windows 为当前用户加密凭据，邮件缓存默认位于更新目录下的 `mail` 子目录，也可通过 `-DataDirectory` 指定。
3. **在手机查看。** 打开「邮件」，点顶部邮箱名称切换收件箱。每个账号首次同步最近 20 封，之后在后台独立增量同步。重连可补发最近 24 小时符合条件的提醒。

在「邮件 → 设置」为当前邮箱选择分析方式，并管理重点联系人。选择「自动选择」后，依次尝试 Antigravity 的 Gemini、Claude 和 GitHub Copilot。也可选择仅使用其中一个服务。电脑会将邮件标题和所需正文发送给所选服务，用于摘要、分类、待办和中文译文。邮箱凭据和附件留在电脑上。额度暂不可用时仍会继续收信，分析稍后重试。

在邮件详情点「用助手起草回复」，核对标题、正文片段和分析服务后可生成可编辑的草稿，再复制到邮箱发送。

如果选择本地处理，可先安装 Ollama 本地模型，再用 `Set-CampusMail.cmd -Address 邮箱地址 -Model 模型名` 配置。在专用密码提示处按回车可沿用现有授权，然后在手机邮箱设置中选择「本地模型」。 [Ollama 本地模式](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)

普通和推广邮件保留在收件箱。重要邮件可提醒，有明确行动要求的邮件进入「工作台 → 快捷入口 → 待办」。详情页可切换原文和中文译文，也可手动调整分类、完成待办或延后一小时提醒。用 `Set-CampusMail.cmd -Address 邮箱地址 -Disconnect` 断开指定账号。

## 待办

从「工作台 → 快捷入口 → 待办」查看各邮箱的 AI 待办，点条目可打开原邮件。「待确认」展示 AI 提取的建议，加入后会进入「待处理」。个人待办保存在手机，可离线添加，在 Android 上支持单次提醒，也可在同一条待办设多个每天重复的时间。左滑删除需再次确认。移除邮件待办后，原邮件仍可在收件箱查看。

## 后台运行与更新

- **手机通知设置。** 从工作台的「连接设置 → 通知设置」调整横幅、声音和静默通知。手机恢复连接后，可补收 Windows 配套服务在最近 24 小时记录的 Codex 任务结果，同一个结果只提醒一次。[后台通知说明](docs/android-background.md)
- **检查兼容性与清理缓存。** 在「电脑 → 连接状态」可分别查看 Codex App Server 和桌面协议状态。在「连接设置 → 本机数据」可选择保留历史的「清除本机连接信息」，或使用「清除本机远程数据」移除手机上的远程历史缓存和草稿。
- **Windows 登录后可用。** 第一次连通后，可以双击 `Enable-Autostart.cmd` 启用登录自启，由计划任务在后台启动配套服务。已单独安装的 Cloudflare 连接器由其服务运行，已配置为 Codex Remote 托管的隧道由计划任务一起启动。`Disable-Autostart.cmd` 可停用配套服务的登录自启。
- **手机冷启动时静默检查。** 发现新版时可选「立即更新」或「稍后再说」，也能在电脑页展开「版本与更新」主动检查。App 下载并校验 APK 后，由 Android 确认安装。安装成功后，App 会清理更新缓存中的安装包。
- **Windows 可用同一个入口更新。** 后台守护程序在配置的更新目录下载并解压 Windows ZIP，安装后清除临时 ZIP。如果新版启动失败，会恢复旧版本。1.1.3 起，新设置后台启动时默认使用解压目录下的 `companion-updates`。切换期间手机会短暂重连，继续使用原配对令牌。[发布记录](docs/releases.md)

### 连不上时先查这三项

| 现象 | 检查方式 |
| --- | --- |
| 同一 Wi-Fi 连不上 | 核对电脑窗口里的 `App address`。如果只显示 `127.0.0.1`，请切回同网的 `Start.cmd` 模式，或通过固定域名连入。 |
| 固定域名连不上 | 看 Cloudflare 控制台的隧道是否在线，再检查 Windows 配套服务是否运行。用浏览器访问你的域名加 `/health`，可查看服务是否响应。 |
| 域名可访问，App 仍离线 | 核对手机填的是 Codex Remote 的配对令牌，再运行手机的连接自检，查看同步请求是否能收到回执。 |

<details>
<summary>自定义文件保存位置</summary>

在 Windows 的 `%LOCALAPPDATA%\CodexMobileRemote\device-tools.json` 配置手机分享目录与聊天附件目录。请选择支持硬链接的本地文件系统，例如 NTFS。更改聊天附件目录后需重启配套服务。

```json
{
  "receiveFolder": "D:\\PhoneDrop\\手机分享",
  "chatAttachmentFolder": "D:\\PhoneDrop\\Codex 对话附件",
  "autoOpen": false
}
```

</details>

## 从源码构建

在 Windows PowerShell 中运行。需要 Git、Git LFS、Node.js 22.12+、JDK 21 和 Android SDK Platform 36。Android 构建使用 `JAVA_HOME` 和 `ANDROID_HOME`。

```powershell
git clone https://github.com/jujubon/codex-remote-android.git
cd codex-remote-android
git lfs pull
npm.cmd ci
npm.cmd run build
npm.cmd test
```

### 连接和通知排查

工作台显示「电脑已连接」时，表示手机已经连上 Windows 配套服务。如果同时看到「Codex 恢复中」，可以先使用文件收件箱、邮件等功能。打开「电脑 → 连接详情」分别查看 Codex 通道、桌面版本和后台通知连接。Windows 会重新查找商店安装的 Codex 并自动重试，最长重试间隔为 30 秒。健康接口仍会在 Codex 未就绪时返回 503。

局域网优先。前台遇到单次局域网探测失败会保留当前连接。切换 Wi-Fi 和移动网络仍会立即重选线路。配置备用地址后，前台在备用连接成功后的 60 秒内优先重新验证该地址。手动重连或切换网络会恢复常规顺序。

个人待办由 Android 本机定时，启动、系统恢复后台服务、重启和应用更新时重新安排。锁屏常延迟时可在「电脑 → 连接详情 → 通知自检」允许精确定时并开启待办闹钟模式。系统可能显示下次闹钟时间。用 20 秒锁屏测试核对接收时间，也可查看上次待办触发延迟。闹钟准时但没有横幅时，请检查待办通知渠道和勿扰设置。手机限制后台运行或强行停止应用可能影响提醒。邮件和助手提醒还需要电脑在线及手机后台连接。

### 构建检查

执行 `npm.cmd run check:workspace` 可只读检查主要源码、被删除的跟踪文件和常见同步冲突副本。根目录构建和两端打包都会执行该检查。请先核对当前工作树和冲突副本，保留未提交的改动。

构建 Android 调试包可运行 `npm.cmd run android:apk -w @codex-mobile/mobile`。调试 APK 使用本机签名，覆盖安装需要与已安装包的签名一致。打包 Windows ZIP 时，准备包含 `python.exe` 的 Python 3.13 Windows x64 嵌入式分发包，再运行下面的命令。

```powershell
.\windows\Package-Host.ps1 -PythonDirectory 'C:\tools\python-embed'
```

## 来源与许可证

Codex Remote 是社区项目，基于 CodexRemote 开发，Windows 原生对话适配复用了 Codex-QQ 的部分实现。项目使用 MIT 许可证。[CodexRemote](https://github.com/qy1603429908/CodexRemote) · [Codex-QQ](https://github.com/IIMovoMII/Codex-QQ) · [MIT 许可证](LICENSE) · [Windows 适配层许可证](apps/server/windows/native/LICENSE)
