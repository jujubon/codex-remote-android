import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

async function loginRecord(codexHome: string) {
  const path = join(codexHome, "auth.json");
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 256 * 1024) return;
    const data = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
    const tokens = data?.tokens;
    const apiKey = typeof data?.OPENAI_API_KEY === "string" ? data.OPENAI_API_KEY : undefined;
    const idToken = typeof tokens?.id_token === "string" ? tokens.id_token : undefined;
    const idPayload = idToken?.split(".")[1];
    const claims = idPayload ? JSON.parse(Buffer.from(idPayload, "base64url").toString("utf8")) : undefined;
    const subject = claims?.sub;
    const account = typeof tokens?.account_id === "string" ? tokens.account_id : undefined;
    const identity = typeof subject === "string" ? [subject, account] : account ?? idToken ?? apiKey;
    if (!identity) return;
    return { identity: createHash("sha256").update(JSON.stringify([data.auth_mode, identity])).digest("hex"),
      email: typeof claims?.email === "string" ? claims.email.toLowerCase() as string : undefined,
      account, apiKey: !!apiKey && !account && !idToken };
  } catch {
    // During an atomic account switch the file can briefly disappear or be unreadable.
    return undefined;
  }
}

export async function codexLoginIdentity(codexHome: string): Promise<string | undefined> {
  return (await loginRecord(codexHome))?.identity;
}

// Compare a freshly restarted bridge with the stable local login. Never send
// the credential, decoded claims, account id or fingerprint to the phone.
export async function matchesReloadedAccount(home: string, identity: string, account: Record<string, unknown> | undefined) {
  const login = await loginRecord(home);
  if (!account || login?.identity !== identity) return false;
  if (login.apiKey) return account.type === "apiKey";
  if (account.type !== "chatgpt") return false;
  if (login.account && account.accountId && account.accountId !== login.account) return false;
  if (login.email) return typeof account.email === "string" && account.email.toLowerCase() === login.email;
  return !!login.account && account.accountId === login.account;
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
    private readonly release: (applied: boolean) => void,
    private readonly confirm?: (identity: string) => Promise<boolean>) {}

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
      if (Date.now() < this.retryAfter) return;
      this.reloadRequested = true;
      if (!this.acquire(current === this.deferred)) return;
      let reloaded = false;
      try {
        await this.restart();
        if ((this.confirm && !await this.confirm(current)) || await this.read() !== current)
          throw new Error("Login changed during reload");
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
    this.candidate = undefined;
    this.retryAfter = 0;
    this.reloadRequested = false;
    this.deferred = undefined;
    if (identity) this.loaded = identity;
  }
}
