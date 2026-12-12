import type { ClientMessage, ConnectionPhase, ServerMessage } from '../types/protocol';
import { isServerMessage, WIRE_PROTOCOL } from '../types/protocol';
import { toWebSocketUrl } from './configStore';
import { discoverLanUrl, supportsLanDiscovery, verifyLocalRoute } from './localRoute';
import type { DefaultNetwork } from './defaultNetwork';

interface RemoteSocketOptions {
  serverUrl: string;
  localUrl?: string;
  backupUrl?: string;
  onRoute?: (url: string) => void;
  onResume?: () => void;
  onRemoteUnavailable?: () => void;
  token: string;
  onMessage: (message: ServerMessage) => void;
  onPhase: (phase: ConnectionPhase, detail?: string) => void;
}

const MAX_RECONNECT_DELAY = 20_000;
const HEARTBEAT_INTERVAL = 20_000;
const PROBE_TIMEOUT = 10_000;
export const REVOKED_CONNECTION = '这台设备的授权已撤销，请重新扫码配对。';
type Route = { kind: 'local' | 'primary' | 'backup'; url: string };
const routeLabels = { local: '局域网', primary: '远程入口', backup: '备用远程入口' } as const;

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
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectAttempts = 0;
  private manuallyClosed = false;
  private welcomed = false;
  private networkListenersInstalled = false;
  private routeTimer: number | null = null;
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

  constructor(private readonly options: RemoteSocketOptions) {}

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
    this.reconnectAttempts = 0;
    this.manuallyClosed = false;
    void this.open(reconnecting);
  }

  retry(): void {
    if (this.revoked || this.manualRecovery) return;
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
    else this.reconnectNow(true);
  }

  private online(): boolean {
    return this.network ? Boolean(this.network.id) : navigator.onLine !== false;
  }

  suspend(): void {
    this.suspended = true;
    this.clearProbe();
  }

  resume(): void {
    this.suspended = false;
    if (this.manuallyClosed || !this.online()) return;
    if (this.socket?.readyState === WebSocket.OPEN && this.welcomed) {
      if (!this.probe?.resuming) this.checkConnection(true);
    } else if (this.socket?.readyState !== WebSocket.CONNECTING && this.socket?.readyState !== WebSocket.OPEN) {
      this.reconnectNow(true);
    }
  }

  send(message: ClientMessage): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.welcomed) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  private async open(reconnecting: boolean, localRoute?: string | null): Promise<void> {
    if (this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return;
    if (!this.online()) {
      this.manualRecovery = false;
      this.options.onPhase('offline', '手机当前没有网络连接；访问局域网主机时请连接同一 Wi-Fi');
      return;
    }

    const generation = ++this.routeGeneration;
    const phase = reconnecting ? 'reconnecting' : 'connecting';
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
    phase: 'connecting' | 'reconnecting', failures: string[]): Promise<void> {
    if (this.manuallyClosed || generation !== this.routeGeneration) return;
    const route = routes[index];
    if (!route) {
      this.manualRecovery = false;
      this.scheduleReconnect(failures.join(' · '));
      this.options.onRemoteUnavailable?.();
      return;
    }
    const { kind, url: serverUrl } = route;
    const label = routeLabels[kind];
    this.options.onPhase(phase, kind === 'backup' ? '正在验证备用远程入口' : `正在连接${label}`);
    const next = (reason: string) => void this.tryRoute(routes, index + 1, generation, phase, [...failures, reason]);
    if (kind === 'backup') {
      if (!await verifyLocalRoute(serverUrl, this.options.token, 3_000)) {
        next('备用入口未响应或未通过配对验证');
        return;
      }
      if (this.manuallyClosed || generation !== this.routeGeneration) return;
      this.options.onPhase(phase, '正在连接备用远程入口');
    }
    let socket: WebSocket;
    try {
      const wsUrl = toWebSocketUrl(serverUrl);
      socket = new WebSocket(wsUrl, remoteSocketProtocols(this.options.token));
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

    socket.onmessage = (event) => {
      if (socket !== this.socket) return;
      try {
        const payload: unknown = JSON.parse(String(event.data));
        const messages = Array.isArray(payload) ? payload : [payload];
        for (const message of messages) {
          if (!isServerMessage(message)) continue;
          if (message.type === 'welcome') {
            if (this.handshakeTimer !== null) window.clearTimeout(this.handshakeTimer);
            this.handshakeTimer = null;
            this.welcomed = true;
            this.missedLocalChecks = 0;
            this.preferBackupUntil = kind === 'backup' ? Date.now() + 60_000 : 0;
            this.manualRecovery = false;
            this.options.onRoute?.(serverUrl);
            this.reconnectAttempts = 0;
            this.options.onPhase('connected', message.codexReady ? undefined : 'Bridge 已连接，但 Codex app-server 尚未就绪');
            this.startHeartbeat();
          }
          if (message.type === 'pong' && this.probe && message.id === this.probe.id) {
            const { resuming } = this.probe;
            this.clearProbe();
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

    socket.onclose = (event) => {
      if (socket !== this.socket) return;
      const wasConnected = this.welcomed;
      this.socket = null;
      this.welcomed = false;
      this.clearTimers();
      if (event.code === 4403) {
        this.revoked = true;
        this.manuallyClosed = true;
        this.manualRecovery = false;
        this.options.onPhase('error', REVOKED_CONNECTION);
        return;
      }
      if (this.manuallyClosed) return;
      if (wasConnected) this.scheduleReconnect(`${label}连接已断开`);
      else {
        markLocalFailure();
        next(`${label}未响应`);
      }
    };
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
    this.options.onPhase('offline', '手机当前没有网络连接；访问局域网主机时请连接同一 Wi-Fi');
  }

  private readonly handleNetworkOnline = (): void => {
    if (this.network || this.manuallyClosed) return;
    if (!this.suspended) this.resume();
    else if (!this.socket) this.reconnectNow(true);
  };

  private installNetworkListeners(): void {
    if (this.networkListenersInstalled) return;
    window.addEventListener('offline', this.handleNetworkOffline);
    window.addEventListener('online', this.handleNetworkOnline);
    if (this.options.localUrl || supportsLanDiscovery(this.options.serverUrl))
      this.routeTimer = window.setInterval(() => void this.refreshRoute(), 10_000);
    this.networkListenersInstalled = true;
  }

  private removeNetworkListeners(): void {
    if (!this.networkListenersInstalled) return;
    window.removeEventListener('offline', this.handleNetworkOffline);
    window.removeEventListener('online', this.handleNetworkOnline);
    if (this.routeTimer !== null) window.clearInterval(this.routeTimer);
    this.routeTimer = null;
    this.networkListenersInstalled = false;
  }

  private async refreshRoute(): Promise<void> {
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
    this.reconnectAttempts += 1;
    const exponential = Math.min(MAX_RECONNECT_DELAY, 800 * 2 ** (this.reconnectAttempts - 1));
    const jitter = Math.floor(Math.random() * 400);
    const delay = exponential + jitter;
    const timing = `${Math.ceil(delay / 1000)} 秒后重试`;
    this.options.onPhase('reconnecting', reason ? `${reason}，${timing}` : timing);
    this.reconnectTimer = window.setTimeout(() => this.open(true), delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (!this.suspended && !document.hidden && !this.probe) this.checkConnection(false);
    }, HEARTBEAT_INTERVAL);
  }

  private checkConnection(resuming: boolean): void {
    this.clearProbe();
    const id = `ping_${++this.probeSequence}`;
    if (!this.send({ type: 'ping', id })) {
      this.reconnectNow(true);
      return;
    }
    const timer = window.setTimeout(() => {
      this.probe = null;
      if (!this.suspended && !document.hidden) this.reconnectNow(true);
    }, PROBE_TIMEOUT);
    this.probe = { id, timer, resuming };
  }

  private clearProbe(): void {
    if (this.probe) window.clearTimeout(this.probe.timer);
    this.probe = null;
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private clearTimers(): void {
    if (this.handshakeTimer !== null) window.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.clearProbe();
    this.stopHeartbeat();
  }
}
