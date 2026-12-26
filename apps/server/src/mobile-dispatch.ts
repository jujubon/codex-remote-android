import { GatewayRequestError } from "./gateway-values.js";

export interface PendingLogin {
  deferred: boolean;
  verify?: () => Promise<boolean>;
}

// The desktop may already be using the new login while the bridge is still
// finishing a mobile turn. A desktop receipt alone cannot release queued work.
export class MobileDispatch {
  private pending?: PendingLogin;
  private retry?: NodeJS.Timeout;

  constructor(private readonly drain: () => void, private readonly switching: () => boolean) {}

  get blocked() { return !!this.pending; }

  requireReady() {
    if (this.pending || this.switching()) throw new GatewayRequestError("account_unverified",
      "手机托管服务正在确认新账号。已有任务可继续引导或停止，新消息请稍后再发送。");
  }

  replace(login?: PendingLogin) {
    clearTimeout(this.retry);
    this.pending = login;
    if (login && !login.deferred) void this.check(login);
  }

  reloaded() {
    if (this.pending) this.replace({ ...this.pending, deferred: false });
  }

  private async check(login: PendingLogin) {
    const verified = !login.verify || await login.verify().catch(() => false);
    if (this.pending !== login) return;
    if (verified) {
      this.pending = undefined;
      this.drain();
    } else {
      this.retry = setTimeout(() => void this.check(login), 5000);
      this.retry.unref();
    }
  }
}
