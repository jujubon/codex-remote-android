import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { handlePairingRequest, startDeviceAdmin } from "../src/device-pairing-http.js";
import { canAccessHttp, canSendRequest } from "../src/device-permissions.js";
import { PairedDevices } from "../src/paired-devices.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

it("confirms a one-use invitation locally, persists only the digest and revokes one device", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cmr-pairing-"));
  const path = join(directory, "devices.json");
  const changes: Array<{ id: string; revoked: boolean }> = [];
  const devices = await PairedDevices.open(path);
  const key = randomBytes(32).toString("hex");
  const admin = startDeviceAdmin(devices, key, (id, revoked) => changes.push({ id, revoked }), 0);
  const publicApi = createServer((request, response) => void handlePairingRequest(request, response, devices, new Set()));
  publicApi.listen(0, "127.0.0.1");
  await Promise.all([once(admin, "listening"), once(publicApi, "listening")]);
  function endpoint(server: typeof admin, route: string) {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server unavailable");
    return "http://127.0.0.1:" + address.port + route;
  }
  const post = (url: string, body?: object, bearer?: string) => fetch(url, {
    method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: "Bearer " + bearer } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  try {
    expect((await fetch(endpoint(admin, "/devices"))).status).toBe(401);
    expect((await post(endpoint(admin, "/invites"), { serverUrl: "https://remote.example.org" }, key)).status).toBe(201);
    const invite = devices.createInvitation();
    const token = "cmrd1." + invite.id + "." + randomBytes(32).toString("hex");
    const claim = endpoint(publicApi, "/api/pairing/claim");
    const status = endpoint(publicApi, "/api/pairing/status");
    const decision = endpoint(admin, "/invites/" + invite.id);
    expect((await post(decision, { approve: true, permissions: ["chat"] }, key)).status).toBe(409);
    const response = await post(claim, { code: invite.code, label: "Test tablet", tokenDigest: hash(token) });
    expect(response.status).toBe(200);
    const { confirmation } = await response.json();
    expect(confirmation).toMatch(/^\d{6}$/);
    const state = await fetch(decision, { headers: { authorization: "Bearer " + key } });
    expect(await state.json()).toMatchObject({ stage: "pending", label: "Test tablet", confirmation });
    expect(devices.authenticate(token)).toBeUndefined();
    expect(await (await post(status, undefined, token)).json()).toEqual({ stage: "pending" });
    expect((await post(claim, { code: invite.code, label: "Duplicate", tokenDigest: hash("different") })).status).toBe(409);
    expect((await post(endpoint(publicApi, "/invites/" + invite.id), { approve: true, permissions: [] }, key)).status).toBe(404);
    expect((await post(decision, { approve: true, permissions: [] }, key)).status).toBe(200);
    expect(await (await post(status, undefined, token)).json()).toMatchObject({ stage: "approved", permissions: [] });
    expect((await post(claim, { code: invite.code, label: "Duplicate", tokenDigest: hash(token) })).status).toBe(410);

    const reloaded = await PairedDevices.open(path);
    const actor = reloaded.authenticate(token);
    expect(actor).toMatchObject({ id: invite.id, permissions: [] });
    expect(await readFile(path, "utf8")).not.toContain(token);
    expect(JSON.stringify(reloaded.list())).not.toContain(hash(token));
    const second = devices.createInvitation();
    const other = "cmrd1." + second.id + "." + randomBytes(32).toString("hex");
    devices.claim(second.code, "Test phone", hash(other));
    await devices.decide(second.id, true, ["chat"]);
    await devices.record(devices.authenticate(other)!, "turn.start");
    const previousAccess = devices.authenticate(other)!;
    const permissionsUrl = endpoint(admin, "/devices/" + second.id + "/permissions");
    expect((await post(permissionsUrl, { permissions: ["files"] }, key)).status).toBe(200);
    await expect(devices.record(previousAccess, "turn.start")).rejects.toMatchObject({ status: 403 });
    expect((await post(endpoint(admin, "/devices/" + invite.id + "/revoke"), {}, key)).status).toBe(200);
    expect(changes).toEqual([{ id: second.id, revoked: false }, { id: invite.id, revoked: true }]);
    expect(devices.authenticate(token)).toBeUndefined();
    expect(devices.lanKey(invite.id)).toBeUndefined();
    expect(devices.authenticate(other)).toMatchObject({ permissions: ["files"] });
    expect((await PairedDevices.open(path)).list().audit.map(entry => entry.action))
      .toEqual(["device.revoked", "device.permissions", "turn.start", "device.paired", "device.paired"]);
  } finally {
    await Promise.all([new Promise<void>(resolve => admin.close(() => resolve())),
      new Promise<void>(resolve => publicApi.close(() => resolve()))]);
    await rm(path, { force: true });
    await rmdir(directory);
  }
});

it("expires invitations and enforces independent scopes at both ingress paths", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cmr-pairing-expiry-"));
  let now = 1;
  try {
    const store = await PairedDevices.open(join(directory, "devices.json"), () => now);
    const invite = store.createInvitation();
    now += 300001;
    expect(() => store.claim(invite.code, "Device", hash("fixture"))).toThrow("已过期");
    const actor = { kind: "device" as const, id: "fixture", label: "Phone", permissions: ["chat" as const] };
    expect(canSendRequest(actor, { type: "turn.start", threadId: "example", text: "hi" })).toBe(true);
    expect(canSendRequest(actor, { type: "turn.start", threadId: "example", text: "hi", permissionMode: "full-access" })).toBe(false);
    expect(canSendRequest(actor, { type: "turn.start", threadId: "example", text: "hi", attachments: [{ uploadId: "id", type: "file" }] })).toBe(false);
    expect(canSendRequest(actor, { type: "approval.resolve", approvalRequestId: 2, decision: "accept" })).toBe(false);
    expect(canAccessHttp(actor, "GET", "/api/device/mail")).toBe(false);
    expect(canAccessHttp(actor, "GET", "/api/device/mail/tasks")).toBe(false);
    expect(canAccessHttp(actor, "POST", "/api/device/cockpit/switch")).toBe(false);
    expect(canAccessHttp(actor, "POST", "/api/device/thread/rename")).toBe(true);
    expect(canAccessHttp(actor, "POST", "/api/device/power/shutdown")).toBe(false);
    expect(canAccessHttp(actor, "POST", "/api/device/inbox/ticket")).toBe(false);
    expect(canAccessHttp({ ...actor, permissions: ["files"] }, "POST", "/api/device/inbox/ticket")).toBe(true);
    expect(canAccessHttp(actor, "POST", "/api/files/ticket")).toBe(false);
    expect(canAccessHttp({ ...actor, permissions: ["control"] }, "POST", "/api/device/power/shutdown")).toBe(true);
    expect(canAccessHttp({ ...actor, permissions: ["files"] }, "POST", "/api/files/ticket")).toBe(true);
  } finally { await rmdir(directory); }
});
