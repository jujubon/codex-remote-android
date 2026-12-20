import { launchDesktop } from "./shared-launcher.js";

const [image, bin, file] = process.argv.slice(2);
if (!image || !bin || !file || process.platform !== "win32") throw new Error("Use Start-SharedCodex.cmd on Windows.");
await launchDesktop(image, bin, file);
