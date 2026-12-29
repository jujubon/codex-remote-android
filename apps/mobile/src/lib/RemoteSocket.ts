import type { ClientMessage, ConnectionPhase, ServerMessage } from '../types/protocol';
import { isServerMessage, WIRE_PROTOCOL } from '../types/protocol';
import { toWebSocketUrl } from './configStore';
import { discoverLanUrl, supportsLanDiscovery, verifyLocalRoute } from './localRoute';
import type { DefaultNetwork } from './defaultNetwork';
import { EmqxSocket } from './emqx';
import { budget, type Mode, type RouteStats } from './routePolicy';
import { raceRoutes, rememberTraffic, type Candidate } from './routeRace';
import { closeReason, ReconnectPolicy, type ConnectionStats } from './reconnectPolicy';
import { linkIntervals, onPowerChange } from './connectionPacing';

interface RemoteSocketOptions {
  serverUrl: string;
  localUrl?: string;
  backupUrl?: string;
  emqxHost?: string;
  routeMode?: Mode;
  onStats?: (stats: ConnectionStats) => void;
  onEmqx?: (active: boolean) => void;
  onRoute?: (url: string) => void;
  onResume?: () => void;
  onRemoteUnavailable?: () => void;
  token: string;
  onMessage: (message: ServerMessage) => void;
  onPhase: (phase: ConnectionPhase, detail?: string) => void;
}

const PROBE_TIMEOUT = 10_000;
export const REVOKED_CONNECTION = '这台设备的授权已撤销，请重新扫码配对。';
type Route = { kind: 'local' | 'primary' | 'backup' | 'emqx'; url: string };
const routeLabels = { local: '局域网', primary: '远程入口', backup: '备用远程入口', emqx: 'EMQX 备用通道' } as const;

function base64UrlUtf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function remoteSocketProtocols(token: string): string[] {
  return [WIRE_PROTOCOL, 'token.' + base64UrlUtf8(token)];
}

export class RemoteSocket {
  private socket: WebSocket | EmqxSocket | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private readonly recovery = new ReconnectPolicy();
  private disconnectReason?: string;
  private manuallyClosed = false;
  private welcomed = false;
  private networkListenersInstalled = false;
  private routeTimer: number | null = null;
  private stopWatchingPower?: () => void;
  private confirmed = false;
  private connectedAt = 0;
  private routeGeneration = 0;
  private failedLocalRoute?: { url: string; retryAfter: number };
  private preferBackupUntil = 0;
  private missedLocalChecks = 0;
  private checkingRoute = false;
  private activeServerUrl = '';
  private activeRoute?: Route['kind'];
  private revoked = false;
  private manualRecovery = false;
  private handshakeTimer: number | null = null;
  private probe: { id: string; timer: number; resuming: boolean } | null = null;
  private probeSequence = 0;
  private suspended = false;
  private network?: DefaultNetwork;
  private contest?: AbortController;
  private stats: RouteStats = { rtt: {} };
  private historySockets = new Set<WebSocket>();
  private lastRequest = 0;
  private lastRace = 0;
  private slowSamples = 0;
  private pingStarted = 0;
  private get mode() { return this.options.routeMode ?? 'smart'; }
  private get budgetKey() { return 'rovedock.traffic'; }

  constructor(private readonly options: RemoteSocketOptions) {
    if (options.emqxHost) {
      try { this.stats.traffic = JSON.parse(localStorage.getItem(this.budgetKey) || 'null') ?? undefined; }
      catch { /* Offline estimates are optional. */ }
    }
  }

  get serverUrl(): string {
    return this.welcomed ? this.activeServerUrl : this.options.serverUrl;
  }

  connect(): void {
    this.manuallyClosed = false;
    this.installNetworkListeners();
    if (!this.online()) {
      this.options.onPhase('offline', '手机当前没有网络连接；访问局域网主机时请连接同一 Wi-Fi');
      return;
    }
    this.open(false);
  }

  disconnect(): void {
    this.manuallyClosed = true;
    this.routeGeneration++;
    this.welcomed = false;
    this.clearTimers();
    this.removeNetworkListeners();
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000, 'client disconnect');
    this.options.onPhase('offline');
  }

  reconnectNow(reconnecting = false): void {
    if (this.revoked) return;
    this.routeGeneration++;
    this.clearTimers();
    const socket = this.socket;
    this.socket = null;
    this.welcomed = false;
    socket?.close();
    this.manuallyClosed = false;
    void this.open(reconnecting);
  }

  retry(): void {
    if (this.revoked || this.manualRecovery) return;
    this.recordDisconnect('手动重连');
    this.preferBackupUntil = 0;
    this.manualRecovery = this.online();
    this.failedLocalRoute = undefined;
    this.reconnectNow(true);
  }

  networkChanged(network: DefaultNetwork): void {
    if (this.network?.id === network.id && this.network.cellular === network.cellular) return;
    this.network = network;
    this.preferBackupUntil = 0;
    if (!this.networkListenersInstalled || this.manuallyClosed) return;
    this.failedLocalRoute = undefined;
    this.manualRecovery = false;
    if (!network.id) this.setOffline();
    else {
      this.recordDisconnect('手机网络切换');
      this.reconnectNow(true);
    }
  }

  private online(): boolean {
    return this.network ? Boolean(this.network.id) : navigator.onLine !== false;
  }

  suspend(): void {
    this.suspended = true;
    this.clearProbe();
    this.stopMaintenance();
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  resume(): void {
    this.suspended = false;
    if (this.manuallyClosed || !this.online() || document.hidden) return;
    if (this.contest && !this.welcomed) return;
    if (this.socket?.readyState === WebSocket.OPEN && this.welcomed) {
      this.connectedAt = Date.now();
      this.restartMaintenance();
      if (!this.probe?.resuming) this.checkConnection(true);
    } else if (this.socket?.readyState !== WebSocket.CONNECTING && this.socket?.readyState !== WebSocket.OPEN) {
      this.reconnectNow(true);
    }
  }

  send(message: ClientMessage): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.welcomed) return false;
    if (message.type !== 'ping') {
      const wasIdle = this.idle();
      this.lastRequest = Date.now();
      if (wasIdle) this.restartMaintenance();
    }
    if (message.type === 'thread.open' || message.type === 'thread.history' || message.type === 'sync.resume') {
      message = { ...message, historyDetails: true };
    }
    if (message.type === 'thread.open' && this.recovery.lightHistory) {
      message = { ...message, historyLimit: Math.min(message.historyLimit ?? 2, 2) };
    }
    if (this.activeRoute === 'emqx') {
      if (message.type === 'thread.history' && message.requestId) return this.loadHistory(message);
      if (message.type === 'thread.open') {
        const limit = budget(this.stats.traffic).tier >= 4 ? 2 : 6;
        message = { ...message, historyLimit: Math.min(message.historyLimit ?? limit, limit) };
      }
    }
    this.socket.send(JSON.stringify(message));
    return true;
  }

  // Older pages are read-only and correlated by request ID. Never replay a turn on another transport.
  private loadHistory(message: Extract<ClientMessage,{type:'thread.history'}>) {
    const generation = this.routeGeneration;
    let socket: WebSocket;
    try {
      socket = new WebSocket(toWebSocketUrl(this.options.serverUrl), remoteSocketProtocols(this.options.token));
    } catch { return false; }
    this.historySockets.add(socket);
    let sent = false;
    const finish = (reply?: ServerMessage) => {
      window.clearTimeout(timer);
      socket.onclose = null;
      socket.onmessage = null;
      this.historySockets.delete(socket);
      socket.close();
      if (this.routeGeneration === generation && this.welcomed)
        this.options.onMessage(reply ?? {type:'error',code:'history_unavailable',requestId:message.requestId,
          message:'批量历史需要原线路连接，稍后请重试。'});
    };
    const timer = window.setTimeout(() => finish(), 18000);
    socket.onclose = () => finish();
    socket.onmessage = event => {
      try {
        const value = JSON.parse(String(event.data));
        for (const item of Array.isArray(value) ? value : [value]) {
          if (!isServerMessage(item)) continue;
          if (!sent && item.type === 'welcome') { sent = true; socket.send(JSON.stringify(message)); }
          if (sent && (item.type === 'error' || item.type === 'thread.history') && item.requestId === message.requestId)
            return finish(item);
        }
      } catch { finish(); }
    };
    return true;
  }

  optimize = () => {
    if (this.contest || this.revoked || this.manuallyClosed || !this.online()) return;
    if (!this.welcomed) return this.retry();
    this.choose(this.routeGeneration, true);
  };

  private recordDisconnect(reason: string) {
    this.disconnectReason = reason;
    this.notifyStats();
  }

  private notifyStats() {
    this.options.onStats?.({ ...this.stats, rtt: { ...this.stats.rtt },
      disconnectReason: this.disconnectReason, lightHistory: this.recovery.lightHistory });
  }

  private publishStats() {
    this.notifyStats();
    if (this.stats.traffic) {
      try { localStorage.setItem(this.budgetKey, JSON.stringify(this.stats.traffic)); } catch { /* optional */ }
    }
  }

  private choose(generation: number, measure = false, localRoute?: string | null) {
    const { serverUrl, backupUrl, token } = this.options;
    const controller = this.contest = new AbortController();
    const mode = this.mode;
    this.lastRace = Date.now();
    const routes: Parameters<typeof raceRoutes>[0] = [{ kind:'primary', url:serverUrl }];
    if (backupUrl) routes.push({ kind:'backup', url:verifyLocalRoute(backupUrl,token,3000).then(ok => ok ? backupUrl : undefined) });
    if (localRoute || (localRoute === undefined && this.canCheckLocalRoute()))
      routes.push({ kind:'local', url:localRoute || this.findLocalRoute() });
    if (mode !== 'normal') routes.push({ kind:'emqx', url:serverUrl });
    const before = this.lastRequest;
    const stats = { ...this.stats, cellular:this.network?.cellular };
    raceRoutes(routes, {
      mode, stats, measure, signal:controller.signal,
      update: value => { this.stats = value; this.publishStats(); },
      connect: route => route.kind === 'emqx' ? new EmqxSocket()
        : new WebSocket(toWebSocketUrl(route.url), remoteSocketProtocols(token)),
      revoked: () => {
        this.revoked = true;
        this.disconnect();
        this.options.onPhase('error', REVOKED_CONNECTION);
      },
      finish: (winner,reason) => {
        this.contest = undefined;
        if (generation !== this.routeGeneration || this.manuallyClosed) { winner?.socket.close(); return; }
        if (this.welcomed) {
          if (!winner || winner.kind === this.activeRoute || this.lastRequest !== before || this.historySockets.size ||
              (this.socket instanceof EmqxSocket && this.socket.hasRequests)) {
            winner?.socket.close();
            return;
          }
          const old = this.socket;
          this.socket = null;
          this.welcomed = false;
          this.clearTimers();
          old?.close();
          this.recordDisconnect('切换连接线路');
          this.options.onPhase('reconnecting','正在切换连接线路');
        }
        if (!winner) {
          this.manualRecovery = false;
          this.recordDisconnect('可用线路均未响应');
          this.scheduleReconnect(reason || '可用线路均未响应');
          this.options.onRemoteUnavailable?.();
          return;
        }
        void this.tryRoute([winner],0,generation,'reconnecting',[],winner);
      },
    });
  }

  private async open(reconnecting: boolean, localRoute?: string | null): Promise<void> {
    if (this.suspended || document.hidden) return;
    if (this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return;
    if (!this.online()) {
      this.manualRecovery = false;
      this.options.onPhase('offline', '手机当前没有网络连接；访问局域网主机时请连接同一 Wi-Fi');
      return;
    }

    const generation = ++this.routeGeneration;
    const phase = reconnecting ? 'reconnecting' : 'connecting';
    if (this.options.emqxHost) {
      this.options.onPhase(phase, '正在选择连接线路');
      this.choose(generation,false,localRoute);
      return;
    }
    const canCheckLan = localRoute === undefined && this.canCheckLocalRoute();
    if (canCheckLan) this.options.onPhase(phase, '正在查找局域网主机');
    const local = localRoute ?? (canCheckLan ? await this.findLocalRoute() : undefined);
    if (this.manuallyClosed || generation !== this.routeGeneration) return;
    const routes: Route[] = [];
    if (local && local !== this.options.serverUrl) routes.push({ kind: 'local', url: local });
    const primary: Route = { kind: 'primary', url: this.options.serverUrl };
    if (this.options.backupUrl) {
      // Remember a successful fallback briefly, but never cache its pairing proof.
      const backup: Route = { kind: 'backup', url: this.options.backupUrl };
      if (Date.now() < this.preferBackupUntil) routes.push(backup, primary);
      else routes.push(primary, backup);
    } else routes.push(primary);
    const failures = canCheckLan && !local ? ['未发现可用的局域网'] : [];
    void this.tryRoute(routes, 0, generation, phase, failures);
  }

  private async tryRoute(routes: Route[], index: number, generation: number,
    phase: 'connecting' | 'reconnecting', failures: string[], winner?: Candidate): Promise<void> {
    if (this.manuallyClosed || generation !== this.routeGeneration) return;
    const route = routes[index];
    if (!route) {
      this.manualRecovery = false;
      this.recordDisconnect('连接超时或未通过验证');
      this.scheduleReconnect(failures.join(' · '));
      this.options.onRemoteUnavailable?.();
      return;
    }
    const { kind, url: serverUrl } = route;
    const label = routeLabels[kind];
    if (!winner) this.options.onPhase(phase, kind === 'backup' ? '正在验证备用远程入口' : `正在连接${label}`);
    const next = (reason: string) => void this.tryRoute(routes, index + 1, generation, phase, [...failures, reason]);
    if (!winner && kind === 'backup') {
      if (!await verifyLocalRoute(serverUrl, this.options.token, 3_000)) {
        next('备用入口未响应或未通过配对验证');
        return;
      }
      if (this.manuallyClosed || generation !== this.routeGeneration) return;
      this.options.onPhase(phase, '正在连接备用远程入口');
    }
    let socket: WebSocket | EmqxSocket;
    try {
      socket = winner?.socket ?? new WebSocket(toWebSocketUrl(serverUrl), remoteSocketProtocols(this.options.token));
    } catch {
      next(`${label}地址无效`);
      return;
    }
    this.activeServerUrl = serverUrl;
    this.activeRoute = kind;
    this.socket = socket;
    const markLocalFailure = () => {
      if (kind === 'local') this.failedLocalRoute = { url: serverUrl, retryAfter: Date.now() + 30_000 };
    };
    this.handshakeTimer = window.setTimeout(() => {
      if (socket !== this.socket || this.welcomed) return;
      this.clearTimers();
      this.socket = null;
      socket.close();
      markLocalFailure();
      next(`${label}连接超时`);
    }, kind === 'local' ? 2600 : index < routes.length - 1 ? 14_000 : 24_000);

    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.welcomed = false;
    };

    socket.onmessage = (event: { data: unknown }) => {
      if (socket !== this.socket) return;
      try {
        const payload: unknown = JSON.parse(String(event.data));
        const messages = Array.isArray(payload) ? payload : [payload];
        for (const message of messages) {
          if (!isServerMessage(message)) continue;
          if (this.options.emqxHost && (message.type === 'welcome' || message.type === 'pong') && message.emqxTraffic)
            rememberTraffic(this.stats, message.emqxTraffic);
          if (message.type === 'welcome') {
            if (this.handshakeTimer !== null) window.clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
            this.welcomed = true;
            if (socket instanceof EmqxSocket) socket.activate(this.options.token, this.options.serverUrl,
              typeof this.stats.rtt.primary === 'number');
            this.missedLocalChecks = 0;
            this.preferBackupUntil = kind === 'backup' ? Date.now() + 60_000 : 0;
            this.manualRecovery = false;
            this.recovery.welcome();
            this.disconnectReason = undefined;
            this.options.onRoute?.(serverUrl);
            this.options.onEmqx?.(kind === 'emqx');
            this.stats.active = kind;
            if (this.options.emqxHost) {
              this.slowSamples = 0;
              this.publishStats();
            } else this.notifyStats();
            this.options.onPhase('connected', message.codexReady ? undefined : 'Bridge 已连接，但 Codex app-server 尚未就绪');
            this.confirmed = false;
            this.connectedAt = Date.now();
            this.restartMaintenance();
          }
          if (message.type === 'pong' && this.probe && message.id === this.probe.id) {
            const { resuming } = this.probe;
            this.clearProbe();
            this.confirmed = true;
            const wasLight = this.recovery.lightHistory;
            this.recovery.confirmed();
            if (wasLight !== this.recovery.lightHistory && !this.options.emqxHost) this.notifyStats();
            if (this.options.emqxHost) {
              const delay = Math.max(1,Math.round(performance.now()-this.pingStarted));
              this.stats.rtt[kind] = delay;
              this.publishStats();
              this.slowSamples = delay > 450 ? this.slowSamples + 1 : 0;
              if (!this.contest && !this.suspended && Date.now()-this.lastRace >= 120000 &&
                  Date.now()-this.lastRequest > 30000 &&
                  (this.slowSamples >= 2 || kind === 'emqx')) this.choose(this.routeGeneration);
            }
            if (resuming) {
              this.options.onResume?.();
              void this.refreshRoute();
            }
          }
          this.options.onMessage(message);
        }
      } catch {
        this.options.onPhase('error', '收到无法解析的服务器消息');
      }
    };

    socket.onclose = (event: { code: number; reason?: string }) => {
      if (socket !== this.socket) return;
      const wasConnected = this.welcomed;
      this.socket = null;
      this.welcomed = false;
      this.clearTimers();
      if (event.code === 4403) {
        this.revoked = true;
        this.recordDisconnect(closeReason(event.code));
        this.manuallyClosed = true;
        this.manualRecovery = false;
        this.options.onPhase('error', REVOKED_CONNECTION);
        return;
      }
      if (this.manuallyClosed) return;
      if (wasConnected) {
        const reason = closeReason(event.code, event.reason);
        if (![1000, 1001, 4410].includes(event.code)) {
          this.recovery.interrupted(event.code === 1009 || (event.code === 1013 &&
            (event.reason === 'send queue full' || event.reason === 'send queue timeout')));
        }
        this.recordDisconnect(reason);
        this.scheduleReconnect(label + ' · ' + reason);
      } else {
        markLocalFailure();
        next(kind === 'emqx' && event.reason ? event.reason : `${label}未响应`);
      }
    };
    if (winner) {
      const receive = socket.onmessage as (event: { data: string }) => void;
      receive({ data:JSON.stringify(winner.messages) });
    }
  }


  private readonly handleNetworkOffline = (): void => {
    if (!this.network) this.setOffline();
  };

  private setOffline(): void {
    if (this.manuallyClosed) return;
    this.routeGeneration++;
    this.clearTimers();
    this.manualRecovery = false;
    const socket = this.socket;
    this.socket = null;
    this.welcomed = false;
    socket?.close(1000, 'device offline');
    this.recordDisconnect('手机无网络');
    this.options.onPhase('offline', '手机当前没有网络连接；访问局域网主机时请连接同一 Wi-Fi');
  }

  private readonly handleNetworkOnline = (): void => {
    if (this.network || this.manuallyClosed) return;
    if (!this.suspended) this.resume();
  };

  private readonly visibilityChanged = () => {
    if (document.hidden) {
      this.stopMaintenance();
      this.clearProbe();
    } else if (!this.suspended) this.resume();
  };

  private installNetworkListeners(): void {
    if (this.networkListenersInstalled) return;
    window.addEventListener('offline', this.handleNetworkOffline);
    window.addEventListener('online', this.handleNetworkOnline);
    document.addEventListener?.('visibilitychange', this.visibilityChanged);
    this.stopWatchingPower = onPowerChange(() => this.restartMaintenance());
    this.networkListenersInstalled = true;
  }

  private removeNetworkListeners(): void {
    if (!this.networkListenersInstalled) return;
    window.removeEventListener('offline', this.handleNetworkOffline);
    window.removeEventListener('online', this.handleNetworkOnline);
    document.removeEventListener?.('visibilitychange', this.visibilityChanged);
    this.stopWatchingPower?.();
    this.stopWatchingPower = undefined;
    this.stopMaintenance();
    this.networkListenersInstalled = false;
  }

  private async refreshRoute(): Promise<void> {
    if (this.contest || this.historySockets.size || this.socket instanceof EmqxSocket && this.socket.hasRequests) return;
    if (!this.canCheckLocalRoute() || this.checkingRoute || !this.welcomed || this.manuallyClosed || this.suspended || document.hidden) return;
    const generation = this.routeGeneration;
    this.checkingRoute = true;
    try {
      const next = await this.findLocalRoute();
      if (generation !== this.routeGeneration || !this.welcomed || this.suspended) return;
      if (next) this.missedLocalChecks = 0;
      // A missed discovery packet is not a network switch. Android network events
      // and the socket heartbeat can still trigger immediate recovery independently.
      if (!next && (this.activeRoute !== 'local' || ++this.missedLocalChecks < 2)) return;
      if (next === this.activeServerUrl) return;
      this.clearTimers();
      const old = this.socket;
      this.socket = null;
      this.welcomed = false;
      old?.close(1000, 'network route changed');
      this.recordDisconnect(next ? '局域网线路切换' : '连续两次未找到局域网');
      void this.open(true, next ?? null);
    } finally { this.checkingRoute = false; }
  }

  private canCheckLocalRoute(): boolean {
    return !this.network?.cellular && (Boolean(this.options.localUrl) || supportsLanDiscovery(this.options.serverUrl));
  }

  private async findLocalRoute(): Promise<string | undefined> {
    const active = this.activeRoute === 'local' ? this.activeServerUrl : undefined;
    const manual = this.options.localUrl;
    for (const url of new Set([active, manual])) {
      if (url && await this.verifyLocalCandidate(url)) return url;
    }
    if (!supportsLanDiscovery(this.options.serverUrl)) return;
    const discovered = await discoverLanUrl(this.options.token);
    if (discovered && discovered !== active && discovered !== manual && await this.verifyLocalCandidate(discovered)) return discovered;
  }

  private verifyLocalCandidate(url: string): Promise<boolean> {
    if (this.failedLocalRoute?.url === url && this.failedLocalRoute.retryAfter > Date.now()) return Promise.resolve(false);
    return verifyLocalRoute(url, this.options.token);
  }

  private scheduleReconnect(reason?: string): void {
    if (this.suspended || document.hidden) {
      this.options.onPhase('reconnecting', '回到前台后重新连接');
      return;
    }
    const delay = this.recovery.retryDelay();
    const timing = `${Math.ceil(delay / 1000)} 秒后重试`;
    this.options.onPhase('reconnecting', reason ? `${reason}，${timing}` : timing);
    this.reconnectTimer = window.setTimeout(() => this.open(true), delay);
  }

  private idle(): boolean {
    return this.confirmed && !this.recovery.lightHistory && !this.slowSamples &&
      Date.now() - Math.max(this.lastRequest, this.connectedAt) >= 60_000;
  }

  private restartMaintenance(): void {
    this.stopMaintenance();
    this.scheduleMaintenance();
  }

  private scheduleMaintenance(): void {
    if (this.suspended || this.manuallyClosed || !this.welcomed || document.hidden) return;
    const { heartbeat, lan } = linkIntervals(this.idle());
    if (this.heartbeatTimer === null) this.heartbeatTimer = window.setTimeout(() => {
      this.heartbeatTimer = null;
      if (!this.probe && !this.suspended && !document.hidden) this.checkConnection(false);
      this.scheduleMaintenance();
    }, heartbeat);
    if (this.routeTimer === null && this.canCheckLocalRoute()) this.routeTimer = window.setTimeout(() => {
      this.routeTimer = null;
      void this.refreshRoute();
      this.scheduleMaintenance();
    }, this.missedLocalChecks ? 10_000 : lan);
  }

  private checkConnection(resuming: boolean): void {
    this.clearProbe();
    const id = `ping_${++this.probeSequence}`;
    this.pingStarted = performance.now();
    if (!this.send({ type: 'ping', id })) {
      this.recoverProbe('心跳发送失败');
      return;
    }
    const timer = window.setTimeout(() => {
      this.probe = null;
      if (!this.suspended && !document.hidden) this.recoverProbe('心跳超时');
    }, PROBE_TIMEOUT);
    this.probe = { id, timer, resuming };
  }

  private recoverProbe(reason: string) {
    this.recovery.interrupted();
    this.recordDisconnect(reason);
    if (!this.recovery.lightHistory) return this.reconnectNow(true);
    this.routeGeneration++;
    this.clearTimers();
    const previous = this.socket;
    this.socket = null;
    this.welcomed = false;
    previous?.close();
    this.scheduleReconnect(reason);
  }

  private clearProbe(): void {
    if (this.probe) window.clearTimeout(this.probe.timer);
    this.probe = null;
  }

  private stopMaintenance(): void {
    if (this.heartbeatTimer !== null) window.clearTimeout(this.heartbeatTimer);
    if (this.routeTimer !== null) window.clearTimeout(this.routeTimer);
    this.heartbeatTimer = null;
    this.routeTimer = null;
  }

  private clearTimers(): void {
    this.contest?.abort();
    this.contest = undefined;
    for (const socket of this.historySockets) socket.close();
    this.historySockets.clear();
    if (this.handshakeTimer !== null) window.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.clearProbe();
    this.stopMaintenance();
  }
}
