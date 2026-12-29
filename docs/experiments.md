# 实验管理

在 Windows 配套目录打开 `Task-Center.exe`，选择「实验管理」，或在主手机打开「电脑 → 实验管理」。本机、远端和调度分别核对。选择来源或点击刷新时才读取，远端失联时显示状态未知。临时配对的设备即使有电脑控制权限也不能访问。

## 三类记录

- **已接入的实验**在自己的代码中确认请求。只能操作当前这次运行，页面不会重建已退出的进程或提交新实验。
- **外部进程**只读。电脑明确登记的成员按原身份核对。原登记、仍在场、挂起是三个不同的数字。进程数量减少时先核实原因，不能推断整组可恢复。
- **科研调度**只读取本机登记的调度报告。调度状态、对话状态和操作系统进程状态彼此独立。终止整个研究目标或新开实验需回到原管理工具。

## 接入新的 Python 运行

资源数据来自单个登记进程或当前仍在场的已核实成员。存续时间包含暂停时间。累计 CPU 按各进程所有线程相加，驻留内存按进程求和，共享页可能重复计算。没有可靠样本时省略，不代表零占用。最近核验的文件检查点仅标记主动接入的运行在安全点成功核验过文件的时间，不代表退出后可以重启。

Windows 包含 `apps/server/windows/rovedock_experiment.py`。把该模块放在自己的 Python 项目可导入的位置。支持同一 Windows 用户或远端同一 Linux 用户。下面仅演示计数，运行时会在本账户下生成一条实验登记。

```python
import time
from rovedock_experiment import Experiment

with Experiment("示例", "计数") as run:
    for group in range(1, 4):
        run.before_group(group)
        for step in range(1, 121):
            time.sleep(1)
            run.safe_point(step, 120)
```

- 每组开工前调用 `before_group`。暂停后续只会阻止下一组开始，允许后续可能立即启动等待中的组。当前已暂停的计算仍需单独继续。
- 在已完成写入、可安全阻塞的边界调用 `safe_point`。仅保留内存时只能在仍存活的原进程中继续。也可传 `checkpoint=path` 指向已经写完的单个非空文件，暂停时记录内容摘要，继续时再次比对。校验失败时保持暂停。模块不会替项目保存、修复或加载模型。
- 结束会在边界抛出 `ExperimentEnded`（继承 `SystemExit`）。不要吞掉这一异常，通过上下文管理器和 `finally` 释放资源。多进程任务应由协调进程在全部工作进程到达同步边界后调用。暂停协调进程不会自动暂停独立的子进程。
- 继续与允许后续的请求在 45 秒后过期，其余请求 10 分钟有效。状态超过 10 分钟未更新时暂停提供操作。长步骤请设置合适的安全点。点刷新核对对应回执和当前状态。尚未收到回执时不要重复提交。进程退出前来不及处理的请求不会转给新运行。
- 状态保存在 Windows 的 `%LOCALAPPDATA%\CodexMobileRemote\experiments` 或 Linux 的 `~/.local/state/rovedock/experiments`，每个运行独立目录。不得共享此目录或让其他用户写入。界面最多列出 150 条，正在进行的任务优先。

## 可选来源

Windows 在当前用户的 `%LOCALAPPDATA%\CodexMobileRemote\experiment-sources.json` 读取 UTF-8 配置。默认只读取本机主动接入的运行。请在本机保管此文件，不上传或随发布包分发。只启用需要的来源。以下字段均为示例值。

```json
{
  "version": 1,
  "remote": { "alias": "lab", "config": "D:\\Lab\\ssh-config" }
}
```

远端使用已有的 Windows OpenSSH 主机别名、已核实的主机密钥和免交互登录。远端须有 Python 3 和 Linux 的 `/proc`。查询通过标准输入发送配套读取程序，不安装常驻服务。实验控制只有接入上面模块的运行可以接收。主机名、命令、配置路径和 PID 不能从手机指定。

需要接入支持 `research.py fleet --json` 的本机科研系统时，可增加 `fleet` 对象，`folder` 为可信本地目录的完整路径，`digest` 为已核对的入口脚本 SHA-256 小写十六进制值。使用本机 Codex 运行环境的 Python。入口变更后需在电脑上核实版本再更新摘要。脚本及其依赖必须由本机可信用户维护。

只读的 `observed` 数组由电脑管理员按已有暂停登记配置。每组需要唯一的 32 位小写十六进制 `id`、`source`（`local` 或 `remote`）、`project`、`label` 及 `members`。每个成员含数值型 `pid` 和字符串 `birth`。Windows 使用创建时间的 FILETIME 整数，Linux 使用本次启动的 boot ID、点号和原进程启动时钟刻度。没有原始身份记录时不要仅靠当前 PID 补登记。登记不会授予任何操作权限。
