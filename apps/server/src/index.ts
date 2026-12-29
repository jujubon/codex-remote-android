import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac } from "node:crypto";
import { BlockList, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { ReaderStream } from "./reader-stream.js";
import { LocalReaderError, localReaderLauncher } from "./local-reader.js";
import { DeviceTools, readChatAttachmentFolder } from "./device-tools.js";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { AppServerBridge } from "./app-server-bridge.js";
import { authenticateHttp, authenticateUpgrade, selectedProtocol } from "./auth.js";
import { canAccessHttp } from "./device-permissions.js";
import { handlePairingRequest, startDeviceAdmin } from "./device-pairing-http.js";
import { json, readJsonBody } from "./http-api.js";
import { hasPermission, PairedDevices, PairingError, type Actor } from "./paired-devices.js";
import { buildCodexEnvironment, HOST_VERSION, loadConfig } from "./config.js";
import { DesktopIpcBridge } from "./desktop-ipc-bridge.js";
import { FileTransferError, FileTransferManager } from "./file-transfer.js";
import { AssistantImages } from "./assistant-images.js";
import { clearConfirmation, FileInbox } from "./file-inbox.js";
import { LAN_PORT, listenForLanDiscovery, trustedLanAddress } from "./lan-discovery.js";
import { WindowsSwitchDesktop } from "./switch-desktop.js";
import { SharedTurnClient } from "./shared-turns.js";
import { MobileGateway } from "./gateway.js";
import { watchEmqx } from "./emqx.js";
import { PromptQueueStore } from "./prompt-queue.js";
import { CompletionJournal } from "./completion-journal.js";
import { readCodexCliVersion } from "./codex-compatibility.js";
import { resolveStoreCodex } from "./store-codex.js";
import { AntigravitySessions, findAntigravityCli } from "./antigravity.js";
import { antigravityUsageReader } from "./antigravity-usage.js";
import { UsageResets } from "./usage-resets.js";
import { CompanionUpdates } from "./companion-updates.js";
import { HostUpdateWork, startsDeviceWork } from "./host-update-work.js";
import { Experiments } from "./experiments.js";
import { idleForRollback } from "./task-center.js";
import { CockpitAccounts, cockpitLaunchRoutes } from "./cockpit-accounts.js";
import { codexLoginIdentity, CodexLoginWatch, matchesReloadedAccount } from "./codex-login-watch.js";
import { asRecord } from "./gateway-values.js";
import { Mailboxes } from "./mailboxes.js";
import { createAntigravityMailRouter } from "./mail-analysis.js";
import { trainingReviewHandler } from "./training-review.js";
import { handleTrainingBackup } from "./training-backup.js";
import { bodyReviewHandler } from "./body-review.js";
import { antigravityImageReview } from "./antigravity-vision.js";
import { GatewayRequestError } from "./gateway-values.js";
import { CopilotCompanion } from "./copilot.js";
import { ClashControls, WindowsClash } from "./clash-controls.js";
import { WebSocketServer } from "ws";
import type { Duplex } from "node:stream";

const config = loadConfig();
const adminKey = process.env.CMR_DEVICE_ADMIN_KEY;
delete process.env.CMR_DEVICE_ADMIN_KEY;
delete process.env.CMR_TOKEN;
const bridge = new AppServerBridge({
  codexBin: config.codexBin,
  resolveBinary: async () => {
    const installation = await resolveStoreCodex(config.codexBin);
    if (installation && installation.binary !== config.codexBin) {
      config.codexBin = installation.binary;
      config.desktopVersion = installation.version;
      gateway.setCliVersion(await readCodexCliVersion(config.codexBin));
    }
    return config.codexBin;
  },
  codexArgs: config.codexArgs,
  env: buildCodexEnvironment(config.codexHome),
  expectedCodexHome: config.codexHome,
});
const desktopIpc = new DesktopIpcBridge(
  config.desktopIpc,
  config.desktopIpcEndpoint,
);
const usageResets = new UsageResets(bridge);
const promptQueue = await PromptQueueStore.create(config.promptQueueFile);
const deviceSettingsPath = join(dirname(config.promptQueueFile), "device-tools.json");
const attachmentFolder = process.env.CMR_UPLOAD_DIRECTORY ? undefined : await readChatAttachmentFolder(deviceSettingsPath);
const uploadDirectory = attachmentFolder ?? config.uploadDirectory;
const allowedRoots = config.fileRoots.filter(root => root !== config.uploadDirectory || uploadDirectory === config.uploadDirectory);
if (attachmentFolder) {
  if (uploadDirectory !== config.uploadDirectory && config.fileRoots.includes(config.uploadDirectory)) {
    const previous = await stat(config.uploadDirectory).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (previous?.isDirectory()) allowedRoots.push(config.uploadDirectory);
  }
  if (!allowedRoots.includes(uploadDirectory)) allowedRoots.push(uploadDirectory);
}
if (allowedRoots.includes(uploadDirectory)) await mkdir(uploadDirectory, { recursive: true, mode: 0o700 });
const files = await FileTransferManager.create({ allowedRoots, uploadDirectory, assistantImages: new AssistantImages(config.codexHome) });
const inbox = new FileInbox(join(dirname(config.promptQueueFile), "file-inbox.json"), files);
await files.cleanupOrphanedUploads(promptQueue.protectedFilePaths());
const antigravityCli = await findAntigravityCli();
const readAntigravityUsage = antigravityUsageReader(antigravityCli);
const antigravity = await AntigravitySessions.open(join(dirname(config.promptQueueFile), "antigravity-threads.json"), antigravityCli)
  .catch(() => { console.warn("[antigravity] could not load saved conversations"); return undefined; });
const [completions, cliVersion] = await Promise.all([
  CompletionJournal.open(join(dirname(config.promptQueueFile), "completion-journal.json"))
    .catch(() => { console.warn("[completion] Offline completion delivery is unavailable."); return undefined; }),
  readCodexCliVersion(config.codexBin),
]);
const pairedDevices = adminKey && adminKey.length >= 32
  ? await PairedDevices.open(join(dirname(config.promptQueueFile), "paired-devices.json"))
    .catch(() => { console.warn("[devices] Could not load paired devices. Existing owner access is still available."); return undefined; })
  : undefined;
const sharedTurns = config.desktopOnly && process.platform === "win32"
  ? new SharedTurnClient(join(dirname(config.promptQueueFile), "shared-endpoint.dpapi")) : undefined;
const gateway = new MobileGateway(bridge, config, desktopIpc, files, promptQueue, undefined, antigravity, completions, cliVersion, pairedDevices, sharedTurns);
const copilot = process.platform === "win32" ? await CopilotCompanion.open(join(dirname(config.promptQueueFile), "copilot"))
  .catch(() => { console.warn("[copilot] could not open the local conversation store"); return undefined; }) : undefined;
if (process.platform === "win32" && config.desktopOnly) gateway.setLauncherProbe(async () => {
  const [routes, installation] = await Promise.all([cockpitLaunchRoutes(), resolveStoreCodex(config.codexBin)]);
  return { ...routes, newerDesktop: !!installation && installation.binary.toLowerCase() !== config.codexBin.toLowerCase() };
});
bridge.on("ready", () => { void gateway.checkCodexReadContracts(); });
const hostWork = new HostUpdateWork(() => !copilot?.busy && gateway.pauseForHostUpdate(), () => gateway.resumeAfterHostUpdate());
const handleDeviceWork = hostWork.guard(handleDevice);
const experiments = new Experiments();
const receiveUpload = hostWork.guard(files.receiveUpload.bind(files));
const routeAntigravity = hostWork.guard(createAntigravityMailRouter());
const askCopilot = copilot && hostWork.guard(copilot.generateText.bind(copilot));
const reviewTraining = trainingReviewHandler(dirname(config.promptQueueFile), routeAntigravity, undefined, askCopilot);
const reviewBody = bodyReviewHandler(process.env.CMR_BODY_MODEL, fetch, {
  antigravity: antigravityCli ? {
    available: async () => true,
    generate: (prompt, schema, images, signal) =>
      antigravityImageReview(antigravityCli, dirname(config.promptQueueFile), prompt, schema, images, signal, routeAntigravity),
  } : undefined,
  copilot: copilot ? {
    available: () => copilot.canAnalyzeImages(),
    generate: (prompt, schema, images, signal) => copilot.generateImageReview(prompt, schema, images, signal),
  } : undefined,
});
const campusMail = process.platform === "win32" && process.env.LOCALAPPDATA
  ? new Mailboxes(join(process.env.LOCALAPPDATA, "CodexMobileRemote"), () => gateway.publishMail(), routeAntigravity, askCopilot) : undefined;
if (campusMail) {
  gateway.mailAlerts = routine => campusMail.alerts(routine);
  campusMail.start();
}
const updates = new CompanionUpdates(() => hostWork.begin(), () => hostWork.end(), undefined,
  () => idleForRollback(join(dirname(config.promptQueueFile), "shared-endpoint.dpapi")));
await updates.restoreGuard().catch(error => console.warn("[updates] Could not restore update guard", error));
const heartbeat = gateway.startHeartbeat();
const device = new DeviceTools(
  deviceSettingsPath,
  process.env.CMR_PHONE_DROP_DIR,
  threadId => gateway.currentTurnForPowerHold(threadId),
  (threadId, turnId) => gateway.turnFinishedForPowerHold(threadId, turnId),
  path => inbox.recordShare(path),
);
const clash = device.supported
  ? new ClashControls(new WindowsClash(device), join(dirname(config.promptQueueFile), "clash-control-pending.json"))
  : undefined;
await clash?.recover();
const clashVerification = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: 200, handleProtocols: selectedProtocol });

function handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
  if (request.url !== "/api/device/clash/verify") {
    gateway.handleUpgrade(request, socket, head);
    return;
  }
  const auth = authenticateUpgrade(request, config, pairedDevices);
  if (!clash || !auth.ok || !hasPermission(auth.actor, "control")) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  const state = clash.verificationState(auth.actor);
  clashVerification.handleUpgrade(request, socket, head, ws => {
    const timeout = setTimeout(() => ws.terminate(), 6500);
    ws.on("error", () => ws.terminate());
    ws.once("close", () => clearTimeout(timeout));
    ws.once("message", data => {
      const alive = () => ws.readyState === ws.OPEN && (auth.actor.kind === "owner" || Boolean(pairedDevices?.canControl(auth.actor.id)));
      const result = state === "ready" ? clash.confirm(data.toString(), auth.actor, alive) : Promise.resolve(state);
      void result.then(result => {
        if (ws.readyState === ws.OPEN) { ws.send(result); ws.close(); }
      }).catch(() => ws.close(1011));
    });
  });
}
const readCodexLogin = () => codexLoginIdentity(config.codexHome);
const loginWatch = new CodexLoginWatch(readCodexLogin, deferred => {
  if (!deferred) cockpit.onExternalLoginChange();
  return gateway.pauseForLoginReload(deferred);
},
  () => bridge.restart(),
  applied => {
    if (applied) cockpit.onLoginReloaded();
    gateway.resumeAfterLoginReload(applied);
  }, identity => gateway.confirmLoginReload(async () => {
    const reply = await bridge.request("account/read", { refreshToken: false }, 2500);
    return matchesReloadedAccount(config.codexHome, identity, asRecord(asRecord(reply)?.account) ?? undefined);
  }));
const cockpitBridge = {
  request: bridge.request.bind(bridge),
  async restart() {
    const identity = await readCodexLogin();
    // Let the existing login watcher reload once mobile-owned work finishes.
    if (!gateway.canReloadCodexBridge()) {
      loginWatch.deferReload(identity);
      return "deferred" as const;
    }
    await bridge.restart();
    loginWatch.markLoaded(identity);
  },
};
const switchDesktop = sharedTurns ? new WindowsSwitchDesktop(join(dirname(config.promptQueueFile), "shared-endpoint.dpapi")) : undefined;
const cockpit = new CockpitAccounts(cockpitBridge, priority => {
  if (!priority && promptQueue.list().some(item => item.status === "queued" || item.status === "sending")) return false;
  return gateway.pauseForAccountSwitch(priority);
}, (verify, applied, pending) => gateway.resumeAfterAccountSwitch(verify, applied, pending),
  wait => device.ensureCodexDesktopOpen(wait, switchDesktop), () => device.openCockpitTools(), config.codexHome, undefined, switchDesktop);
const fileCleanup = setInterval(() => void Promise.all([files.cleanupExpired(), files.cleanupOrphanedUploads(promptQueue.protectedFilePaths())]).catch((error) => console.warn("[files] cleanup", error)), 60_000);
fileCleanup.unref();
const attachmentCleanup = setInterval(() => void gateway.cleanupCompletedAttachments().catch(error => console.warn("[files] attachment cleanup", error)), 30_000);
attachmentCleanup.unref();

const readerViewerPort = config.port === 65535 ? 8788 : config.port + 1;
const reader = new ReaderStream(readerViewerPort, Date.now,
  localReaderLauncher(process.env.CMR_PHONE_READER_SCRIPT, readerViewerPort),
  localReaderLauncher(process.env.CMR_PHONE_READER_SCRIPT, readerViewerPort, true));
const deviceAdmin = pairedDevices && adminKey
  ? startDeviceAdmin(pairedDevices, adminKey, (id, revoked) => {
    gateway.disconnectDevice(id, revoked);
    if (revoked || !pairedDevices.canControl(id)) reader.disconnectDevice(id);
  }) : undefined;
const server = createServer((request, response) => void handleHttp(request, response));
const backupServer = process.platform === "win32" && config.host === "127.0.0.1"
  ? createServer((request, response) => void handleHttp(request, response, true))
  : undefined;
let localBinding: {
  listener: ReturnType<typeof createServer>;
  address: string;
  cidr: string;
  subnet: BlockList;
  sockets: Set<Socket>;
} | undefined;
let localListenerTimer: ReturnType<typeof setInterval> | undefined;
let closeDiscovery: (() => void) | undefined;

function closeLocalListener(): void {
  const binding = localBinding;
  localBinding = undefined;
  if (!binding) return;
  binding.listener.close();
  for (const socket of binding.sockets) socket.destroy();
}

async function handleHttp(request: IncomingMessage, response: ServerResponse, backup = false): Promise<void> {
  if (request.url?.startsWith("/api/pairing/")) {
    await handlePairingRequest(request, response, pairedDevices, config.allowedOrigins);
    return;
  }
  const proofRequest = /^\/api\/local-proof\?nonce=([a-f0-9]{32})(?:&device=([a-f0-9]{32}))?$/.exec(request.url ?? "");
  const trustedLan = request.socket.localPort === LAN_PORT && request.socket.localAddress === localBinding?.address;
  if (request.method === "GET" && proofRequest && (backup || trustedLan)) {
    const origin = request.headers.origin;
    if (origin && !config.allowedOrigins.has(origin)) {
      json(response, 403, { error: "origin_not_allowed" });
      return;
    }
    if (origin) response.setHeader("access-control-allow-origin", origin);
    const key = proofRequest[2] ? pairedDevices?.lanKey(proofRequest[2]) : config.token;
    if (!key) { json(response, 404, { error: "not_found" }); return; }
    json(response, 200, { proof: createHmac("sha256", key).update(`codex-remote-local-v1:${proofRequest[1]}`).digest("hex") });
    return;
  }
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(bridge.ready ? 200 : 503, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify({
      ok: bridge.ready,
      service: "codex-mobile-remote",
      version: HOST_VERSION,
      desktopIpc: desktopIpc.ready,
      desktopIpcSupported: desktopIpc.supported,
      desktopIpcReady: desktopIpc.ready,
      desktopIpcIssue: desktopIpc.issue,
      desktopReadMode: gateway.desktopReadStatus(),
    }));
    return;
  }

  if (request.url?.startsWith("/api/reader/")) {
    const actor = authenticateHttp(request.headers.authorization, config, pairedDevices);
    if ((request.headers.origin && !config.allowedOrigins.has(request.headers.origin)) ||
        !actor) {
      request.resume();
      json(response, 401, { error: "unauthorized" });
      return;
    }
    if (!hasPermission(actor, "control")) { request.resume(); json(response, 403, { error: "此设备未获电脑控制权限。" }); return; }
    try { await reader.ingest(request, response, actor.kind === "device" ? actor.id : undefined); }
    catch { if (!response.destroyed && !response.headersSent) json(response, 400, { error: "投屏请求未完成。" }); }
    return;
  }

  const isDevice = request.url?.startsWith("/api/device/");
  if (isDevice || request.url?.startsWith("/api/files/")) {
    const origin = request.headers.origin;
    if (origin && !config.allowedOrigins.has(origin)) {
      json(response, 403, { error: "origin_not_allowed" });
      return;
    }
    if (origin) {
      response.setHeader("access-control-allow-origin", origin);
      response.setHeader("vary", "Origin");
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "Authorization, Content-Type, X-CMR-Filename, X-CMR-Request-Id, X-CMR-Delete-After-Turn, ngrok-skip-browser-warning",
        "access-control-max-age": "600",
        "cache-control": "no-store",
      });
      response.end();
      return;
    }
    const actor = authenticateHttp(request.headers.authorization, config, pairedDevices);
    if (!actor) {
      response.writeHead(401, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (!canAccessHttp(actor, request.method ?? "", request.url ?? "")) {
      json(response, 403, { error: "这台设备没有执行此操作的权限。" });
      return;
    }
    try {
      if (actor.kind === "device" && request.method === "POST") await pairedDevices?.record(actor, request.url!);
      if (isDevice) {
        const handle = startsDeviceWork(request.method, request.url) ? handleDeviceWork : handleDevice;
        await handle(request, response, actor);
        return;
      }
      if (request.method === "POST" && request.url === "/api/files/upload") {
        const encodedName = String(request.headers["x-cmr-filename"] ?? "file");
        let fileName = "file";
        try { fileName = decodeURIComponent(encodedName); } catch { fileName = encodedName; }
        const contentLength = Number.parseInt(String(request.headers["content-length"] ?? ""), 10);
        const upload = await receiveUpload({
          stream: request,
          fileName,
          mimeType: request.headers["content-type"],
          contentLength: Number.isFinite(contentLength) ? contentLength : null,
          deleteAfterTurn: request.headers["x-cmr-delete-after-turn"] === "1",
        });
        json(response, 201, upload);
        return;
      }
      if (request.method === "POST" && request.url === "/api/files/ticket") {
        const body = await readJsonBody(request, 64 * 1024);
        const path = typeof body.path === "string" ? body.path : "";
        const ticket = await files.createDownloadTicket(path);
        json(response, 201, ticket);
        return;
      }
      const match = request.method === "GET" ? /^\/api\/files\/download\/([A-Za-z0-9_-]{22,128})$/.exec(request.url ?? "") : null;
      if (match) {
        const download = await files.claimDownload(match[1]!);
        response.writeHead(200, {
          "content-type": download.mimeType,
          "content-length": String(download.size),
          "access-control-expose-headers": "Content-Disposition",
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(download.fileName)}`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        download.stream.on("error", () => response.destroy());
        download.stream.pipe(response);
        return;
      }
      json(response, 404, { error: "not_found" });
    } catch (error) {
      const status = error instanceof FileTransferError ? error.httpStatus : error instanceof PairingError
        ? error.status : error instanceof LocalReaderError ? 409 : 500;
      json(response, status, { error: error instanceof Error ? error.message : "file transfer failed" });
    }
    return;
  }

  json(response, 404, { error: "not_found" });
}

async function handleDevice(request: IncomingMessage, response: ServerResponse, actor: Actor): Promise<void> {
  if (request.method === "POST" && request.url === "/api/device/compatibility") {
    request.resume();
    if (actor.kind !== "owner") { json(response, 403, { error: "仅主设备可以核对兼容性。" }); return; }
    json(response, 200, { checked: await gateway.recheckCompatibility() });
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/experiments") {
    if (actor.kind !== "owner") { request.resume(); json(response, 403, { error: "仅主设备可以查看实验。" }); return; }
    const result = await experiments.handle(await readJsonBody(request, 1024));
    json(response, 200, result);
    return;
  }
  if (request.url?.startsWith("/api/device/clash/")) {
    if (!clash) { json(response, 404, { error: "当前电脑未提供代理控制。" }); return; }
    if (request.method === "GET" && request.url === "/api/device/clash/status") {
      json(response, 200, await clash.status());
      return;
    }
    if (request.method === "POST" && request.url === "/api/device/clash/open") {
      request.resume();
      json(response, 200, await clash.open());
      return;
    }
    if (request.method === "POST" && request.url === "/api/device/clash/change") {
      json(response, 202, await clash.begin(await readJsonBody(request, 2048), actor));
      return;
    }
    if (request.method === "POST" && request.url === "/api/device/clash/measure") {
      const { group, node } = await readJsonBody(request, 2048);
      json(response, 200, await clash.measure(group, node));
      return;
    }
    json(response, 404, { error: "未找到代理控制操作。" });
    return;
  }
  if (request.url?.startsWith("/api/device/copilot/")) {
    if (!copilot) json(response, 404, { error: "当前电脑未提供 Copilot。" });
    else if (actor.kind !== "owner") json(response, 403, { error: "请使用主设备连接 GitHub Copilot。" });
    else await copilot.handle(request, response);
    return;
  }
  if ((request.method === "GET" || request.method === "POST") && request.url === "/api/device/body-review") {
    if (actor.kind !== "owner") {
      request.resume();
      json(response, 403, { error: "请使用主配对设备分析身材照片。" });
      return;
    }
    await reviewBody(request, response);
    return;
  }
  if (request.method === "POST" && (request.url === "/api/device/training/review" || request.url === "/api/device/training/review/saved")) {
    await reviewTraining(request, response, actor.kind === "owner" ? "owner" : actor.id, request.url.endsWith("/saved"), actor.kind === "owner");
    return;
  }
  if (request.url === "/api/device/training/backup" && (request.method === "GET" || request.method === "POST")) {
    if (actor.kind !== "owner") { json(response, 403, { error: "请使用主配对设备管理训练备份。" }); return; }
    await handleTrainingBackup(request, response, join(dirname(config.promptQueueFile), "training-backup.encrypted.json"));
    return;
  }
  if (campusMail && request.method === "GET" && request.url === "/api/device/mail/overview") {
    await campusMail.discover();
    json(response, 200, campusMail.overview());
    return;
  }
  if (campusMail && request.method === "GET" && request.url === "/api/device/mail/tasks") {
    await campusMail.discover();
    json(response, 200, campusMail.tasks());
    return;
  }
  const mailboxRoute = /^\/api\/device\/mail(?:\/account\/([a-f0-9]{64}))?(?:\/(sync|settings))?$/.exec(request.url ?? "");
  const mailboxId = mailboxRoute?.[1];
  const mailboxAction = mailboxRoute?.[2];
  if (campusMail && mailboxRoute && request.method === "GET" && !mailboxAction) {
    await campusMail.discover();
    json(response, 200, campusMail.list(mailboxId));
    return;
  }
  if (campusMail && request.method === "POST" && mailboxAction === "sync") {
    json(response, 202, await campusMail.sync(mailboxId));
    return;
  }
  if (campusMail && request.method === "POST" && mailboxAction === "settings") {
    try {
      const body = await readJsonBody(request, 24_000);
      json(response, 200, await campusMail.configure(mailboxId, body));
    } catch (error) {
      json(response, 400, { error: error instanceof Error ? error.message : "无法保存邮箱设置。" });
    }
    return;
  }
  const mailReplyId = /^\/api\/device\/mail\/([a-f0-9]{64})\/reply-draft$/.exec(request.url ?? "")?.[1];
  if (campusMail && request.method === "POST" && mailReplyId) {
    const { provider, confirmed } = await readJsonBody(request, 1024);
    if (confirmed !== true) { json(response, 400, { error: "请先确认要交给助手的邮件内容。" }); return; }
    const controller = new AbortController();
    const abort = () => controller.abort();
    response.once("close", abort);
    try {
      const result = await campusMail.draftReply(mailReplyId, provider, AbortSignal.any([controller.signal, AbortSignal.timeout(100_000)]));
      if (!response.destroyed) json(response, 200, result);
    } catch (error) {
      if (!response.destroyed) json(response, 409, { error: error instanceof Error ? error.message : "暂时无法生成草稿。" });
    } finally { response.off("close", abort); }
    return;
  }
  const mailActionId = /^\/api\/device\/mail\/([a-f0-9]{64})\/action$/.exec(request.url ?? "")?.[1];
  if (campusMail && request.method === "POST" && mailActionId) {
    try {
      const { operation } = await readJsonBody(request, 1024);
      json(response, 200, await campusMail.change(mailActionId, operation));
    } catch (error) {
      json(response, 400, { error: error instanceof Error ? error.message : "无法保存邮件状态。" });
    }
    return;
  }
  const mailId = /^\/api\/device\/mail\/([a-f0-9]{64})$/.exec(request.url ?? "")?.[1];
  if (campusMail && request.method === "GET" && mailId) {
    const mail = campusMail.read(mailId);
    json(response, mail ? 200 : 404, mail ?? { error: "这封邮件已不在 App 的近期收件箱。" });
    return;
  }
  if ((request.method === "GET" || request.method === "POST") && request.url === "/api/device/cockpit/accounts") {
    request.resume();
    json(response, 200, await cockpit.list(request.method === "POST"));
    return;
  }
  if (request.method === "GET" && request.url === "/api/device/cockpit/status") {
    json(response, 200, cockpit.status());
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/cockpit/recheck") {
    if (actor.kind !== "owner") { request.resume(); json(response, 403, { error: "仅主设备可核实切号。" }); return; }
    const { operationId } = await readJsonBody(request, 512);
    json(response, 200, await cockpit.recheck(operationId));
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/cockpit/quota") {
    const { key } = await readJsonBody(request, 1024);
    json(response, 200, await cockpit.refreshQuota(key));
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/cockpit/switch") {
    const { key, confirm, allowTrayExit, switchDuringTasks, waitForIdle, idleKey, cancelOperationId } = await readJsonBody(request, 1024);
    if (confirm !== true) throw new FileTransferError("INVALID_ARGUMENT", "请确认切换 Codex 账号。", 400);
    // The new actions intentionally omit key so an older host cannot treat them as immediate switches.
    if (waitForIdle !== undefined || idleKey !== undefined || cancelOperationId !== undefined) {
      if (actor.kind !== "owner" || key !== undefined || allowTrayExit !== undefined || switchDuringTasks !== undefined ||
          (cancelOperationId !== undefined ? waitForIdle !== undefined || idleKey !== undefined : waitForIdle !== true))
        throw new FileTransferError("INVALID_ARGUMENT", "无法确认预约操作，请刷新账号列表。", 400);
      if (cancelOperationId !== undefined) json(response, 200, cockpit.cancel(cancelOperationId));
      else json(response, 202, await cockpit.start(idleKey, false, false, true));
      return;
    }
    json(response, 202, await cockpit.start(key, allowTrayExit === true, actor.kind === "owner" && switchDuringTasks === true));
    return;
  }
  if (request.method === "GET" && request.url === "/api/device/status") {
    const status = await device.status();
    if (!hasPermission(actor, "files")) {
      status.receiveFolder = null;
      status.autoOpen = false;
    }
    const control = hasPermission(actor, "control");
    json(response, 200, { ...status, version: HOST_VERSION, computerControls: control && status.computerControls,
      displayControl: control && status.displayControl, desktopCloseSupported: control && status.desktopCloseSupported,
      clashControl: control && Boolean(clash),
      reader: control ? reader.status() : undefined, hostUpdateSupported: actor.kind === "owner" && updates.supported });
    return;
  }
  if (request.method === "GET" && request.url === "/api/device/audio/mute" && device.supported) {
    json(response, 200, await device.audioMuteStatus());
    return;
  }
  if (request.method === "GET" && request.url === "/api/device/display/power" && device.supported) {
    json(response, 200, await device.displayPowerStatus());
    return;
  }
  if (request.method === "GET" && request.url === "/api/device/update/status") {
    json(response, 200, { update: await updates.status(actor.kind === "owner"),
      rollbackTarget: actor.kind === "owner" ? updates.rollbackTarget : undefined });
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/update/rollback") {
    if (actor.kind !== "owner") { request.resume(); json(response, 403, { error: "仅主设备可以回退电脑服务。" }); return; }
    const { from, version, confirm } = await readJsonBody(request, 1024);
    json(response, 202, await updates.rollback(from, version, confirm));
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/update/start") {
    const { version, cancellable } = await readJsonBody(request, 1024);
    json(response, 202, await updates.start(version, cancellable === true));
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/update/cancel") {
    const { attemptId } = await readJsonBody(request, 1024);
    json(response, 200, await updates.cancel(attemptId));
    return;
  }
  if (request.method === "GET" && request.url === "/api/device/usage") {
    try {
      json(response, 200, await gateway.readAccountUsage());
    } catch (error) {
      if (!(error instanceof GatewayRequestError)) throw error;
      json(response, 409, { error: error.message, code: error.code });
    }
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/usage/reset/prepare") {
    const body = await readJsonBody(request, 1024);
    json(response, 200, await usageResets.prepare(body.creditId));
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/usage/reset/confirm") {
    const body = await readJsonBody(request, 1024);
    json(response, 200, { outcome: await usageResets.confirm(body.token) });
    return;
  }
  if (request.method === "GET" && request.url === "/api/device/antigravity/usage") {
    json(response, 200, await readAntigravityUsage());
    return;
  }
  if ((request.method === "GET" || request.method === "POST") && request.url === "/api/device/antigravity/models") {
    if (!antigravity) throw new FileTransferError("INVALID_ARGUMENT", "Antigravity 暂不可用。", 409);
    json(response, 200, { models: await antigravity.listModels(request.method === "POST") });
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/antigravity/thread/delete") {
    const { threadId } = await readJsonBody(request, 1024);
    if (typeof threadId !== "string" || !/^antigravity:[a-f0-9-]{36}$/i.test(threadId)) {
      throw new FileTransferError("INVALID_ARGUMENT", "无效的 Antigravity 对话编号。", 400);
    }
    await gateway.deleteAntigravityThread(threadId);
    json(response, 200, { threadId });
    return;
  }
  if (request.method === "POST" && request.url === "/api/device/thread/rename") {
    const { threadId, title: rawTitle } = await readJsonBody(request, 2048);
    if (typeof threadId !== "string" || !/^(?:antigravity:)?[\da-fA-F]{8}(?:-[\da-fA-F]{4}){3}-[\da-fA-F]{12}$/.test(threadId))
      throw new FileTransferError("INVALID_ARGUMENT", "无效的对话编号。", 400);
    const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
    if (!title || [...title].length > 120 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cs}]/u.test(title))
      throw new FileTransferError("INVALID_ARGUMENT", "标题须为 1 至 120 个字符的单行文字。", 400);
    json(response, 200, await gateway.renameThread(threadId, title));
    return;
  }
  if (request.method === "GET" && request.url === "/api/device/inbox") {
    json(response, 200, await inbox.listing((await device.settings()).folder));
    return;
  }
  const preview = request.method === "GET" ? /^\/api\/device\/inbox\/(preview|thumbnail)\/([a-f0-9]{64})$/.exec(request.url ?? "") : null;
  if (preview) {
    const image = await inbox.preview((await device.settings()).folder, preview[2]!, preview[1] === "thumbnail");
    response.writeHead(200, {
      "content-type": image.mime,
      "content-length": String(image.size),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.on("close", () => image.stream.destroy());
    image.stream.on("error", () => response.destroy());
    image.stream.pipe(response);
    return;
  }
  if (!device.supported || request.method !== "POST") {
    json(response, 404, { error: "此电脑未提供设备工具。" });
    return;
  }
  switch (request.url) {
    case "/api/device/inbox/ticket": {
      const body = await readJsonBody(request, 2048);
      json(response, 201, await inbox.ticket((await device.settings()).folder, body.id));
      return;
    }
    case "/api/device/inbox/use": {
      const body = await readJsonBody(request, 2048);
      json(response, 200, await inbox.use((await device.settings()).folder, body.id));
      return;
    }
    case "/api/device/inbox/delete": {
      const body = await readJsonBody(request, 2048);
      json(response, 200, await inbox.remove((await device.settings()).folder, body.id, path => gateway.isInboxAttachmentInUse(path)));
      return;
    }
    case "/api/device/inbox/clear": {
      const body = await readJsonBody(request, 1024);
      const expected = clearConfirmation(body);
      json(response, 200, await inbox.clear((await device.settings()).folder, path => gateway.isInboxAttachmentInUse(path), expected));
      return;
    }
    case "/api/device/reader/open-local":
      request.resume();
      json(response, 200, await reader.openLocal());
      return;
    case "/api/device/reader/open-remote":
      request.resume();
      json(response, 200, await reader.openRemote());
      return;
    case "/api/device/antigravity/open":
      request.resume();
      await device.openAntigravityDesktop();
      break;
    case "/api/device/codex/open":
      request.resume();
      json(response, 200, { codexDesktop: await device.openCodexDesktop() });
      return;
    case "/api/device/codex/close":
    case "/api/device/antigravity/close":
      request.resume();
      json(response, 200, { closing: await device.closeDesktop(request.url === "/api/device/codex/close" ? "codex" : "antigravity") });
      return;
    case "/api/device/clipboard/read":
      json(response, 200, await device.clipboardRead());
      return;
    case "/api/device/clipboard/write":
      await device.clipboardWrite((await readJsonBody(request, 384 * 1024)).text);
      break;
    case "/api/device/power/lock":
      await device.lock();
      break;
    case "/api/device/power/shutdown": {
      const body = await readJsonBody(request, 1024);
      if (body.confirm !== true) throw new FileTransferError("INVALID_ARGUMENT", "请确认关闭电脑。", 400);
      json(response, 202, device.requestShutdown());
      return;
    }
    case "/api/device/audio/mute": {
      const body = await readJsonBody(request, 1024);
      json(response, 200, await device.setAudioMute(body.muted));
      return;
    }
    case "/api/device/display/power": {
      const body = await readJsonBody(request, 1024);
      json(response, 200, await device.setDisplayOff(body.displayOff));
      return;
    }
    case "/api/device/power/hold": {
      const body = await readJsonBody(request, 2048);
      await device.startHold(body.minutes, body.threadId);
      json(response, 200, await device.status());
      return;
    }
    case "/api/device/power/release":
      device.cancelHold();
      json(response, 200, await device.status());
      return;
    case "/api/device/share/file":
      json(response, 201, await device.file(request, files));
      return;
    case "/api/device/share/link": {
      const body = await readJsonBody(request, 16 * 1024);
      json(response, 201, await device.link(body.requestId, body.url));
      return;
    }
    default:
      json(response, 404, { error: "not_found" });
      return;
  }
  json(response, 200, { ok: true });
}

server.on("upgrade", handleUpgrade);
backupServer?.on("upgrade", handleUpgrade);
backupServer?.on("error", error => console.warn("[server] Loopback backup listener unavailable:", error.message));

let stopEmqx: (() => void) | undefined;
async function shutdown(signal: string): Promise<void> {
  stopEmqx?.();
  console.log(`[server] received ${signal}; shutting down`);
  clearInterval(heartbeat);
  clearInterval(fileCleanup);
  clearInterval(attachmentCleanup);
  clearInterval(localListenerTimer);
  updates.close();
  loginWatch.stop();
  closeDiscovery?.();
  device.stopHold();
  await clash?.restoreOnShutdown();
  campusMail?.stop();
  reader.close();
  gateway.close();
  await copilot?.close();
  await desktopIpc.stop();
  await bridge.stop();
  await completions?.flush();
  closeLocalListener();
  backupServer?.close();
  deviceAdmin?.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("uncaughtException", (error) => {
  console.error("[server] uncaught exception", error);
  void shutdown("uncaughtException");
});
process.on("unhandledRejection", (error) => {
  console.error("[server] unhandled rejection", error);
});

console.log(`[server] Codex home ${config.codexHome}`);
await loginWatch.start();
// Keep pairing, files, reminders and the other assistants available during a Desktop update.
void bridge.start().catch(() => console.warn("[server] Codex unavailable, retrying in background."));
await desktopIpc.start();
server.listen(config.port, config.host, () => {
  stopEmqx = watchEmqx(config, pairedDevices);
  reader.listen();
  console.log(`[server] listening on http://${config.host}:${config.port}`);
  console.log(`[server] websocket endpoint ws://${config.host}:${config.port}/ws`);
  if (config.packagedNodeReplRuntime)
    console.log(`[server] packaged Node REPL runtime ${config.packagedNodeReplRuntime.nodeRepl}`);
});
backupServer?.listen(18790, "127.0.0.1");
// The tunnel and local recovery endpoints stay available without a LAN exception.
if (config.host === "127.0.0.1" && process.env.CMR_SKIP_LAN_LISTENER !== "1") {
  const stateDirectory = dirname(config.promptQueueFile);
  const adapterFile = join(stateDirectory, "lan-interface.txt");
  const readSetting = (path: string) => readFile(path, "utf8").then(value => value.trim(), () => "");
  let adapterName = await readSetting(adapterFile);
  if (!adapterName) {
    const previousAddress = await readSetting(join(stateDirectory, "lan-address.txt"));
    const interfaces = networkInterfaces();
    adapterName = Object.keys(interfaces).find(name =>
      trustedLanAddress(interfaces, name, previousAddress)?.address === previousAddress) ?? "";
    if (adapterName) await writeFile(adapterFile, adapterName, { flag: "wx" }).catch(() => {});
  }
  if (adapterName) {
    const refreshLocalListener = () => {
      const adapter = trustedLanAddress(networkInterfaces(), adapterName, localBinding?.address);
      if (localBinding && adapter?.cidr === localBinding.cidr) return;
      closeLocalListener();
      if (!adapter?.cidr) return;
      const { address, cidr } = adapter;
      const subnet = new BlockList();
      subnet.addSubnet(address, Number(cidr.split("/")[1]));
      const listener = createServer((request, response) => void handleHttp(request, response));
      const sockets = new Set<Socket>();
      localBinding = { listener, address, cidr, subnet, sockets };
      listener.prependListener("connection", socket => {
        if (!socket.remoteAddress || !subnet.check(socket.remoteAddress)) {
          socket.destroy();
          return;
        }
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
      });
      listener.on("upgrade", handleUpgrade);
      listener.on("error", error => {
        if (localBinding?.listener === listener) closeLocalListener();
        console.warn("[server] LAN listener unavailable:", error.message);
      });
      listener.listen(LAN_PORT, address);
    };
    refreshLocalListener();
    closeDiscovery = listenForLanDiscovery(config.token, () => localBinding?.listener.listening ? localBinding : undefined,
      id => pairedDevices?.lanKey(id));
    localListenerTimer = setInterval(refreshLocalListener, 5000);
    localListenerTimer.unref();
  }
}
