import { launchDesktop } from "./shared-launcher.js";

const [image, bin, file, alias] = process.argv.slice(2);
if (!image || !bin || !file || !alias || process.platform !== "win32") throw new Error("Use Start-SharedCodex.cmd on Windows.");
process.stdout.on("error", () => {}); // The launcher may already have exited.
await launchDesktop(image, bin, file, alias, ready => process.stdout.write(ready ? "ready\n" : "fallback\n"));
