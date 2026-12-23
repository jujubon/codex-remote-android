import { serveCockpit } from "./cockpit-stdio.js";

const [bin, file, ...args] = process.argv.slice(2);
if (process.platform !== "win32" || !bin || !file || !await serveCockpit(bin, file, args)) {
  process.exitCode = 78; // no desktop input consumed, use native stdio
}
