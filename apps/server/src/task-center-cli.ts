import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { taskCenter } from "./task-center.js";
import { Experiments } from "./experiments.js";

// One local request on inherited pipes. This is not a network API. Paths,
// commands, server addresses and credentials are never accepted as input.
if (process.platform !== "win32" || !process.env.LOCALAPPDATA || process.stdin.isTTY) process.exit(1);
try {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const data of process.stdin) {
    text += data;
    if (text.length > 32768) throw new Error("Invalid selection");
  }
  const file = join(process.env.LOCALAPPDATA, "CodexMobileRemote", "shared-endpoint.dpapi");
  const selection = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (selection?.action === "open") process.env.CMR_PYTHON = fileURLToPath(new URL("../../../python/python.exe", import.meta.url));
  const result = selection?.action === "experiments" ? await new Experiments().handle(selection.request)
    : await taskCenter(file, selection);
  process.stdout.write(JSON.stringify(result));
} catch {
  process.stdout.write(JSON.stringify({ ok: false, message: "未能核实操作结果。请刷新查看，不会自动重试。" }));
}
