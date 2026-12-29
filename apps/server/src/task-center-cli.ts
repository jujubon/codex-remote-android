import { join } from "node:path";
import { taskCenter } from "./task-center.js";

// One local request on inherited pipes. This is not a network API. Paths,
// commands, server addresses and credentials are never accepted as input.
if (process.platform !== "win32" || !process.env.LOCALAPPDATA || process.stdin.isTTY) process.exit(1);
try {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const data of process.stdin) {
    text += data;
    if (text.length > 1024) throw new Error("Invalid selection");
  }
  const file = join(process.env.LOCALAPPDATA, "CodexMobileRemote", "shared-endpoint.dpapi");
  const result = await taskCenter(file, JSON.parse(text.replace(/^\uFEFF/, "")));
  process.stdout.write(JSON.stringify(result));
} catch {
  process.stdout.write(JSON.stringify({ ok: false, message: "未能核实操作结果。请刷新查看，不会自动重试。" }));
}
