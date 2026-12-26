import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export async function codexLoginIdentity(codexHome: string): Promise<string | undefined> {
  const path = join(codexHome, "auth.json");
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 256 * 1024) return;
    const data = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
    const tokens = data?.tokens;
    const apiKey = typeof data?.OPENAI_API_KEY === "string" ? data.OPENAI_API_KEY : undefined;
    const idToken = typeof tokens?.id_token === "string" ? tokens.id_token : undefined;
    const idPayload = idToken?.split(".")[1];
    const subject = idPayload ? JSON.parse(Buffer.from(idPayload, "base64url").toString("utf8"))?.sub : undefined;
    const account = typeof tokens?.account_id === "string" ? tokens.account_id : undefined;
    const identity = typeof subject === "string" ? [subject, account] : account ?? idToken ?? apiKey;
    if (!identity) return;
    return createHash("sha256").update(JSON.stringify([data.auth_mode, identity])).digest("hex");
  } catch {
    // During an atomic account switch the file can briefly disappear or be unreadable.
    return undefined;
  }
}

export class CodexLoginWatch {
  private timer?: ReturnType<typeof setInterval>;
  private checking = false;
  private candidate?: string;
  private loaded?: string;
  private deferred?: string;
  private reloadRequested = false;
  private retryAfter = 0;

  constructor(private readonly read: () => Promise<string | undefined>,
    private readonly acquire: (deferred: boolean) => boolean, private readonly restart: () => Promise<void>,
    private readonly release: (applied: boolean) => void) {}

  async start() {
    this.loaded = await this.read();
    this.timer = setInterval(() => void this.check().catch(() => undefined), 2400);
    this.timer.unref();
  }

  stop() { clearInterval(this.timer); }

  async check() {
    if (this.checking) return;
    this.checking = true;
    try {
      const current = await this.read();
      if (current && current !== this.deferred) this.deferred = undefined;
      if (!current || (current === this.loaded && !this.reloadRequested)) { this.candidate = undefined; return; }
      if (this.candidate !== current) { this.candidate = current; return; }
      if (Date.now() < this.retryAfter || !this.acquire(current === this.deferred)) return;
      let reloaded = false;
      try {
        await this.restart();
        this.markLoaded(current);
        reloaded = true;
      } catch {
        this.retryAfter = Date.now() + 15_000;
      } finally { this.release(reloaded); }
    } finally { this.checking = false; }
  }

  deferReload(identity: string | undefined) {
    // The receipt can precede the auth file replacement, including a switch
    // back to the currently loaded login. Always settle an explicit deferral.
    this.reloadRequested = true;
    this.deferred = identity;
  }

  markLoaded(identity: string | undefined) {
    this.reloadRequested = false;
    this.deferred = undefined;
    if (identity) this.loaded = identity;
  }
}
