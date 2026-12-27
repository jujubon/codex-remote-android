import { localImagePath, markdownImageLine } from "@codex-mobile/protocol";
import type { Stats } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { asRecord } from "./gateway-values.js";

const maxReferences = 1024;
const maxPath = 2048;

function matchesImage(path: string, bytes: Buffer): boolean {
  const tag = (offset: number, len: number) => bytes.toString("latin1", offset, offset + len);
  switch (extname(path).toLowerCase()) {
    case ".png": return tag(0, 8) === "\x89PNG\r\n\x1a\n" && tag(12, 4) === "IHDR";
    case ".jpg": case ".jpeg": return tag(0, 3) === "\xff\xd8\xff";
    case ".gif": return tag(0, 6) === "GIF89a" || tag(0, 6) === "GIF87a";
    case ".webp": return tag(0, 4) === "RIFF" && tag(8, 4) === "WEBP" && tag(12, 3) === "VP8";
    case ".avif": return tag(4, 4) === "ftyp" && ["avif", "avis"].includes(tag(8, 4));
    case ".bmp": return tag(0, 2) === "BM";
    default: return false;
  }
}

/** Only references observed on the Codex side can enter this index. No directory is shared. */
export class AssistantImages {
  private readonly entries = new Map<string, symbol>();
  constructor(private readonly home: string) {}

  clear() { this.entries.clear(); }

  rememberTurns(threadId: string, turns: unknown[]) {
    for (const turn of turns) {
      const items = asRecord(turn)?.items;
      if (Array.isArray(items)) for (const item of items) this.rememberItem(threadId, item);
    }
  }

  rememberItem(threadId: string, raw: unknown) {
    const item = asRecord(raw);
    if (!item || !/^(agentMessage|assistantMessage)$/i.test(String(item.type)) || item.questions) return;
    const content = item.text ?? item.content ?? item.message;
    const text = Array.isArray(content) ? content.map(p => typeof p === "string" ? p : asRecord(p)?.text)
      .filter(p => typeof p === "string").join("\n") : content;
    if (typeof text !== "string" || !text.includes("![") || !/^[a-zA-Z0-9_-]{1,128}$/.test(threadId)) return;
    let fence = "";
    for (const rawLine of text.split(/\r\n?|\n/)) {
      const line = rawLine.trim();
      if (fence) {
        if (line === fence) fence = "";
        continue;
      }
      if (line.startsWith("~~~") || line.startsWith("```")) { fence = line.slice(0, 3); continue; }
      if (!line.startsWith("![") || line.length > maxPath * 4) continue;
      const image = markdownImageLine.exec(line);
      const path = image && localImagePath(image[2] ?? image[3] ?? "");
      if (!path || path.length > maxPath || !isAbsolute(path) || /^[/\\]{2}/.test(path)
          || /[\x00-\x1f:]/.test(path.replace(/^[a-z]:[/\\]/i, "")) || path.split(/[/\\]/).includes("..")) continue;
      const absolute = resolve(path);
      const parts = relative(this.home, absolute).split(sep);
      const [kind, year, month, day, id] = parts;
      const visualization = kind === "visualizations" && /^\d{4}$/.test(year)
        && /^\d\d$/.test(month) && /^\d\d$/.test(day) && id === threadId && parts.length >= 6;
      const generated = kind === "generated_images" && parts[1] === threadId && parts.length >= 3;
      if ((!visualization && !generated) || parts.some(p => p.startsWith(".") || /[. ]$/.test(p))) continue;
      const ref = this.entries.get(absolute) ?? Symbol();
      this.entries.delete(absolute);
      this.entries.set(absolute, ref);
      if (this.entries.size > maxReferences) this.entries.delete(this.entries.keys().next().value!);
    }
  }

  // No disk I/O during history pagination or live rendering. Check the file on demand,
  // then bind the ticket to the same file identity and reference through claimDownload.
  async verify(path: string) {
    const ref = this.entries.get(path);
    if (!ref) return;
    const canonical = await realpath(path);
    if (relative(path, canonical) !== "") return;
    const before = await stat(canonical);
    if (!before.isFile() || before.nlink !== 1 || before.size < 16) return;
    const matches = (s: Stats) => this.entries.get(path) === ref && s.isFile() && s.nlink === 1 &&
      before.dev === s.dev && before.ino === s.ino && before.size === s.size &&
      before.mtimeMs === s.mtimeMs && before.ctimeMs === s.ctimeMs;
    const file = await open(canonical, "r");
    try {
      if (!matches(await file.stat())) return;
      const bytes = Buffer.alloc(16);
      if ((await file.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length || !matchesImage(canonical, bytes)) return;
      return { canonical, matches, modifiedAt: before.mtimeMs };
    } finally {
      await file.close();
    }
  }
}
