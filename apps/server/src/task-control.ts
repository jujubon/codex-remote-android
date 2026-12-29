import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { runningTasks, stopTask } from "./worker-tasks.js";

if (process.platform !== "win32" || !process.stdin.isTTY || !process.env.LOCALAPPDATA) process.exit(1);
const file = join(process.env.LOCALAPPDATA, "CodexMobileRemote", "shared-endpoint.dpapi");
const terminal = createInterface({ input: process.stdin, output: process.stdout });
try {
  for (;;) {
    console.log("\n随行台  |  正在执行的共享对话\n");
    const { result, incomplete } = await runningTasks(file);
    result.forEach((row, i) => console.log(" " + (i + 1) + ". " + row.title + "  [" + row.threadId.slice(0, 8) + "]"));
    if (!result.length) console.log("未检测到可控制的共享轮次。");
    if (incomplete) console.log("部分服务状态未确认，请刷新或回到原桌面核对。");
    const input = (await terminal.question("\n输入编号查看停止选项，回车刷新，Q 退出 > ")).trim();
    if (input.toLowerCase() === "q") break;
    const selected = result[Number(input) - 1];
    if (!selected || !/^[1-9]\d*$/.test(input)) continue;
    console.log("\n" + selected.title + "  [" + selected.threadId.slice(0, 8) + "]");
    console.log("仅中断这轮 Codex 对话，关联命令可能中断，独立实验可能继续运行。");
    if ((await terminal.question("输入 STOP 确认，其他输入返回 > ")).trim() !== "STOP") continue;
    try {
      console.log(await stopTask(selected) ? "已提交停止请求，请刷新核对。" : "轮次已经变化，未执行。");
    } catch { console.log("未确认操作结果，请先核对任务。不会自动重试。"); }
  }
} catch { console.log("无法确认共享服务，请稍后再试。"); }
finally { terminal.close(); }
