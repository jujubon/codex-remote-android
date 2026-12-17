import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerConfig } from "./config.js";
import type { PairedDevices } from "./paired-devices.js";
import { EmqxChannel, inbound } from "./emqx-channel.js";
import { EmqxTraffic, setTrafficMeter } from "./emqx-traffic.js";

export function brokerHost(input: unknown) {
  if (typeof input === "string" && /^(?:[a-z0-9][a-z0-9-]{0,62}\.){1,6}emqxsl\.(cn|com)$/.test(input)) return input;
  throw new Error("Invalid EMQX host");
}

// Decrypt only in the current Windows user session, without secrets in argv or env.
function unlock(cipher: string): Promise<{ host: string; password: string }> {
  return new Promise((resolve, reject) => {
    const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
      "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
      "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";
    const processPath = join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const child = execFile(processPath, ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 8000, maxBuffer: 32768 }, (error, stdout) => {
        try {
          if (error) throw error;
          const value = JSON.parse(Buffer.from(stdout.trim(), "base64").toString("utf8"));
          if (typeof value.password !== "string" || !value.password) throw new Error();
          resolve({ host: brokerHost(value.host), password: value.password });
        } catch { reject(new Error("Cannot open EMQX settings")); }
      });
    child.stdin?.on("error", () => {}).end(cipher);
  });
}

export async function startBroker(config: ServerConfig, devices: PairedDevices | undefined, settings: {host: string; password: string}) {
  const { connect } = await import("mqtt");
  const meter = new EmqxTraffic(process.env.CMR_STATE_DIRECTORY);
  setTrafficMeter(meter);
  let live = true;
  let retry: NodeJS.Timeout | undefined;
  let delay = 3000;
  let release: (() => void) | undefined;
  function open() {
    if (!live) return;
    meter.add(6000);
    const client = connect("mqtts://" + brokerHost(settings.host) + ":8883", {
      clientId: "rdpc-" + randomBytes(8).toString("hex"),
      username: "rovedock-pc", password: settings.password, clean: true, protocolVersion: 5,
      rejectUnauthorized: true, servername: settings.host, connectTimeout: 10000, keepalive: 35,
      reconnectPeriod: 0, queueQoSZero: false, resubscribe: false,
      properties: { sessionExpiryInterval: 0, maximumPacketSize: 128 * 1024 },
    });
    let ready = false;
    let pending = 0;
    let closed = false;
    const channel = new EmqxChannel(config, devices, (topic, data) => {
      if (closed || !ready || !client.connected) return;
      meter.packet(data.length);
      pending += data.length;
      if (pending > 8 * 1024 * 1024) return stop();
      client.publish(topic, data, { qos: 1, retain: false, properties: { messageExpiryInterval: 30 } },
        error => { pending -= data.length; if (error) stop(); });
    });
    const sweep = setInterval(() => channel.expire(), 5000);
    const keepAlive = setInterval(() => meter.add(150), 35000);
    const timeout = setTimeout(() => { if (!ready) stop(); }, 16000);
    function stop() {
      if (closed) return;
      closed = true;
      clearInterval(sweep);
      clearInterval(keepAlive);
      clearTimeout(timeout);
      channel.clear();
      client.end(true);
      if (live) {
        retry = setTimeout(open, delay + Math.random() * 1500);
        delay = Math.min(delay * 2, 120000);
      }
    }
    release = stop;
    client.on("error", stop);
    client.on("close", stop);
    client.on("connect", () => {
      if (closed) return;
      client.subscribe(inbound + "+", { qos: 1, rh: 2 }, (error, grants) => {
        if (closed) return;
        if (error || grants?.[0]?.qos !== 1) return stop();
        ready = true;
        delay = 3000;
        console.log("[emqx] Backup ready");
      });
    });
    client.on("message", (topic, data, packet) => {
      if (ready && !closed && !packet.retain && packet.qos === 1) {
        meter.packet(data.length);
        if (data[0] === 72 && data[1] === 58) meter.add(6000);
        channel.receive(topic, data);
      }
    });
  }
  open();
  return () => { live = false; clearTimeout(retry); release?.(); setTrafficMeter(); };
}

export function watchEmqx(config: ServerConfig, devices: PairedDevices | undefined) {
  if (process.platform !== "win32" || config.host !== "127.0.0.1" || !process.env.CMR_STATE_DIRECTORY) return;
  const file = join(process.env.CMR_STATE_DIRECTORY, "emqx.dpapi");
  let previous = "";
  let retryAfter = 0;
  let busy = false;
  let closed = false;
  let release: (() => void) | undefined;
  async function refresh() {
    if (busy || closed) return;
    busy = true;
    try {
      const cipher = await readFile(file, "ascii").catch(() => "");
      if (closed || (cipher === previous && (!retryAfter || Date.now() < retryAfter))) return;
      retryAfter = 0;
      release?.();
      release = undefined;
      previous = cipher;
      if (!cipher || cipher === "disabled" || cipher.length > 32768) return;
      const settings = await unlock(cipher);
      if (closed) return;
      release = await startBroker(config, devices, settings);
      if (closed) release();
    } catch {
      retryAfter = Date.now() + 60_000;
      console.warn("[emqx] Backup disabled. Check local settings.");
    }
    finally { busy = false; }
  }
  void refresh();
  const timer = setInterval(() => void refresh(), 10000);
  timer.unref();
  return () => { closed = true; clearInterval(timer); release?.(); };
}
