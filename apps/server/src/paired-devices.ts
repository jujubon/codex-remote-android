import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DevicePermission } from "@codex-mobile/protocol";

export const devicePermissions = ["chat", "approvals", "files", "control"] as const satisfies readonly DevicePermission[];
const idPattern = /^[0-9a-f]{32}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const deviceTokenPattern = /^cmrd1\.([0-9a-f]{32})\.[0-9a-f]{64}$/;
const inviteCodePattern = /^([0-9a-f]{32})\.[0-9a-f]{64}$/;
const lifetime = 5 * 60_000;
const maxDevices = 32;
const maxAuditEntries = 400;

interface StoredDevice {
  id: string;
  label: string;
  permissions: DevicePermission[];
  pairedAt: number;
  digest: string;
}

type DeviceAccess = Omit<StoredDevice, "digest" | "pairedAt">;
export type Actor = { kind: "owner" } | ({ kind: "device" } & DeviceAccess);

interface AuditEntry {
  deviceId: string;
  deviceLabel: string;
  action: string;
  at: number;
}

type PendingClaim = { label: string; digest: string; confirmation: string };
type Invitation = { id: string; digest: string; expiresAt: number; pending?: PendingClaim; decision?: "approved" | "denied" };

export class PairingError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function matches(actual: string, expected: string): boolean {
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

function publicDevice({ digest: _secret, ...device }: StoredDevice) {
  return device;
}

function isPermission(value: unknown): value is DevicePermission {
  return devicePermissions.some(permission => permission === value);
}

function readPermissions(value: unknown): DevicePermission[] {
  if (!Array.isArray(value) || !value.every(isPermission)) throw new PairingError(400, "无效的设备权限。");
  return [...new Set(value)];
}

export function hasPermission(actor: Actor | undefined, permission: DevicePermission): boolean {
  return actor?.kind === "owner" || actor?.permissions.includes(permission) === true;
}

export class PairedDevices {
  private devices = new Map<string, StoredDevice>();
  private audit: AuditEntry[] = [];
  private invitations = new Map<string, Invitation>();
  private queue = Promise.resolve();

  private constructor(private readonly filename: string, private readonly now: () => number) {}

  static async open(filename: string, now = Date.now): Promise<PairedDevices> {
    const store = new PairedDevices(filename, now);
    const text = await readFile(filename, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (text !== undefined) {
      const data: { devices: StoredDevice[]; audit: AuditEntry[] } = JSON.parse(text);
      if (!Array.isArray(data.devices) || data.devices.length > maxDevices || !Array.isArray(data.audit)
          || data.devices.some(device => !device || !idPattern.test(device.id) || !digestPattern.test(device.digest)
            || typeof device.label !== "string" || !Number.isFinite(device.pairedAt)
            || !Array.isArray(device.permissions) || !device.permissions.every(isPermission))) {
        throw new Error("Invalid paired device store");
      }
      store.devices = new Map(data.devices.map(device => [device.id, device]));
      store.audit = data.audit.slice(-maxAuditEntries);
    }
    return store;
  }

  authenticate(token: string): Actor | undefined {
    const id = deviceTokenPattern.exec(token)?.[1];
    const device = id ? this.devices.get(id) : undefined;
    if (!device || !matches(digest(token), device.digest)) return;
    const { label, permissions } = device;
    return { kind: "device", id: device.id, label, permissions };
  }

  isActive(id: string): boolean { return this.devices.has(id); }

  canControl(id: string): boolean { return this.devices.get(id)?.permissions.includes("control") === true; }

  lanKey(id: string): string | undefined { return this.devices.get(id)?.digest; }

  createInvitation() {
    this.expireInvitations();
    for (const [id, invite] of this.invitations) if (invite.decision) this.invitations.delete(id);
    if (this.invitations.size >= 8) throw new PairingError(409, "请先关闭其他配对邀请。");
    if (this.devices.size >= maxDevices) throw new PairingError(409, "已达设备上限，请先撤销一台设备。");
    const id = randomBytes(16).toString("hex");
    const code = id + "." + randomBytes(32).toString("hex");
    const expiresAt = this.now() + lifetime;
    this.invitations.set(id, { id, digest: digest(code), expiresAt });
    return { id, code, expiresAt };
  }

  claim(code: unknown, label: unknown, tokenDigest: unknown) {
    const id = typeof code === "string" ? inviteCodePattern.exec(code)?.[1] : undefined;
    const invite = id ? this.getInvitation(id) : undefined;
    if (!invite || typeof code !== "string" || !matches(digest(code), invite.digest)) {
      throw new PairingError(410, "配对码无效或已过期，请在电脑上生成新码。");
    }
    if (invite.decision) throw new PairingError(410, "请在电脑上生成新配对码。");
    if (typeof label !== "string" || !label.trim() || label.length > 48 || /[\p{Cc}\p{Cf}]/u.test(label)
        || typeof tokenDigest !== "string" || !digestPattern.test(tokenDigest)) {
      throw new PairingError(400, "请输入 1 至 48 个字符的设备名称。");
    }
    if (invite.pending) {
      if (matches(tokenDigest, invite.pending.digest)) return { confirmation: invite.pending.confirmation };
      throw new PairingError(409, "该二维码已有配对请求，请在电脑上生成新码。");
    }
    const confirmation = (randomBytes(4).readUInt32BE() % 1_000_000).toString().padStart(6, "0");
    invite.pending = { label: label.trim(), digest: tokenDigest, confirmation };
    return { confirmation };
  }

  poll(token: string) {
    const id = deviceTokenPattern.exec(token)?.[1];
    if (!id) throw new PairingError(410, "配对请求已结束，请重新扫码。");
    const actor = this.authenticate(token);
    if (actor?.kind === "device") return { stage: "approved", label: actor.label, permissions: actor.permissions };
    const invite = this.getInvitation(id);
    if (!invite?.pending || !matches(digest(token), invite.pending.digest) || invite.decision === "approved") {
      throw new PairingError(410, "配对请求已结束，请重新扫码。");
    }
    return { stage: invite.decision ?? "pending" };
  }

  inspectInvitation(id: string) {
    const invite = this.getInvitation(id);
    if (!invite) return { stage: "expired" };
    return {
      stage: invite.decision ?? (invite.pending ? "pending" : "waiting"),
      label: invite.pending?.label,
      confirmation: invite.pending?.confirmation,
      expiresAt: invite.expiresAt,
    };
  }

  decide(id: string, approve: boolean, permissions: unknown): Promise<void> {
    return this.serialize(async () => {
      const invite = this.getInvitation(id);
      if (!invite || invite.decision) throw new PairingError(410, "配对请求已结束。");
      if (!approve) {
        invite.decision = "denied";
        return;
      }
      if (!invite.pending) throw new PairingError(409, "设备还没有提交配对请求。");
      if (this.devices.size >= maxDevices) throw new PairingError(409, "设备数量已达上限。");
      const device = { id, label: invite.pending.label, digest: invite.pending.digest,
        permissions: readPermissions(permissions), pairedAt: this.now() };
      const next = new Map(this.devices).set(id, device);
      await this.persist(next, this.auditWith(device, "device.paired"));
      invite.decision = "approved";
    });
  }

  revoke(id: string): Promise<void> {
    return this.serialize(async () => {
      const device = this.devices.get(id);
      if (!device) throw new PairingError(404, "设备已经撤销。");
      const next = new Map(this.devices);
      next.delete(id);
      await this.persist(next, this.auditWith(device, "device.revoked"));
    });
  }

  updatePermissions(id: string, permissions: unknown): Promise<void> {
    return this.serialize(async () => {
      const device = this.devices.get(id);
      if (!device) throw new PairingError(404, "设备已经撤销。");
      const updated = { ...device, permissions: readPermissions(permissions) };
      const next = new Map(this.devices).set(id, updated);
      await this.persist(next, this.auditWith(updated, "device.permissions"));
    });
  }

  record(actor: Actor, action: string): Promise<void> {
    if (actor.kind === "owner") return Promise.resolve();
    return this.serialize(async () => {
      const current = this.devices.get(actor.id);
      if (!current || current.permissions !== actor.permissions) throw new PairingError(403, "此设备的授权已变更，请重新连接。");
      await this.persist(this.devices, this.auditWith(actor, action));
    });
  }

  list() {
    return { devices: [...this.devices.values()].map(publicDevice), audit: [...this.audit].reverse() };
  }

  private getInvitation(id: string): Invitation | undefined {
    this.expireInvitations();
    return this.invitations.get(id);
  }

  private expireInvitations(): void {
    const now = this.now();
    for (const [id, invite] of this.invitations) if (invite.expiresAt <= now) this.invitations.delete(id);
  }

  private auditWith(device: { id: string; label: string }, action: string) {
    return [...this.audit, { deviceId: device.id, deviceLabel: device.label, action, at: this.now() }].slice(-maxAuditEntries);
  }

  private serialize(work: () => Promise<void>): Promise<void> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async persist(devices: Map<string, StoredDevice>, audit: AuditEntry[]): Promise<void> {
    const temporary = this.filename + "." + randomBytes(8).toString("hex") + ".tmp";
    await mkdir(dirname(this.filename), { recursive: true, mode: 0o700 });
    try {
      await writeFile(temporary, JSON.stringify({ devices: [...devices.values()], audit }), { mode: 0o600, flag: "wx" });
      await rename(temporary, this.filename);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    this.devices = devices;
    this.audit = audit;
  }
}
