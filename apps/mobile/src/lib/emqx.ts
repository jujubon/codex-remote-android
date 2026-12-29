import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

type Frame = { id: string; text?: string; code?: number; reason?: string };
const native = registerPlugin<{
  addListener(event: 'frame', callback: (frame: Frame) => void): Promise<PluginListenerHandle>;
  connect(options: { id: string }): Promise<void>;
  send(options: { id: string; text: string }): Promise<void>;
  close(options: { id: string }): Promise<void>;
}>('Emqx');

type Reply = { status: number; data: unknown };
let active: { socket: EmqxSocket; token: string; url: string; primaryReady: boolean } | undefined;
export function preferHttpUsage(config: {pairingToken:string;serverUrl:string}, action: string) {
  return active?.primaryReady && active.token === config.pairingToken && active.url === config.serverUrl &&
    ['usage','copilot/usage','antigravity/usage'].includes(action);
}
const actions = new Set(['status', 'usage', 'antigravity/usage', 'antigravity/models', 'copilot/usage',
  'audio/mute', 'display/power', 'power/lock', 'power/hold', 'power/release', 'clash/status', 'clash/open', 'clash/measure', 'experiments']);

export function relayDeviceRequest(config: {pairingToken: string; serverUrl: string}, action: string,
  method: string, body: object | undefined, timeout: number) {
  if (active && active.token === config.pairingToken && active.url === config.serverUrl && actions.has(action))
    return active.socket.request(action, method, body, timeout);
}

export class EmqxSocket {
  private pending = new Map<number, (reply?: Reply) => void>();
  private nextId = 0;
  get hasRequests() { return this.pending.size > 0; }
  activate(token: string, url: string, primaryReady = false) { active = { socket: this, token, url, primaryReady }; }

  request(action: string, method: string, body: object | undefined, timeout: number) {
    return new Promise<Reply>((resolve, reject) => {
      const id = ++this.nextId;
      const timer = window.setTimeout(() => this.pending.get(id)?.(), timeout);
      this.pending.set(id, reply => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (reply) resolve(reply);
        else reject(new Error('电脑未确认，请先核对状态再重试。'));
      });
      this.send(JSON.stringify({ type: 'emqx.request', id, action, method, body }));
    });
  }
  readyState: number = WebSocket.CONNECTING;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  onopen?: () => void;
  private readonly id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  private handle?: PluginListenerHandle;

  constructor() {
    void this.start().catch(() => this.close(1006, '备用通道启动失败'));
  }

  private async start() {
    const handle = await native.addListener('frame', frame => {
      if (frame.id !== this.id || this.readyState === WebSocket.CLOSED) return;
      if (frame.code !== undefined) return this.close(frame.code, frame.reason);
      if (typeof frame.text !== 'string') return;
      if (frame.text.startsWith('{"type":"emqx.reply",')) {
        const reply = JSON.parse(frame.text);
        this.pending.get(reply.id)?.(reply);
        return;
      }
      if (this.readyState === WebSocket.CONNECTING) {
        this.readyState = WebSocket.OPEN;
        this.onopen?.();
      }
      this.onmessage?.({ data: frame.text });
    });
    if (this.readyState === WebSocket.CLOSED) return handle.remove();
    this.handle = handle;
    await native.connect({ id: this.id });
  }

  send(text: string) {
    if (this.readyState !== WebSocket.OPEN) return;
    void native.send({ id: this.id, text }).catch(() => this.close(1006, '备用通道发送失败'));
  }

  close(code = 1000, reason = '') {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    if (active?.socket === this) active = undefined;
    for (const finish of this.pending.values()) finish();
    void this.handle?.remove().catch(() => {});
    void native.close({ id: this.id }).catch(() => {});
    this.onclose?.({ code, reason });
  }
}

// A separate session never changes the active route or starts a chat turn.
export function measureEmqx(signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('已取消'));
    const socket = new EmqxSocket();
    const start = performance.now();
    let connected = 0;
    let sent = 0;
    const samples: number[] = [];
    const stop = () => socket.close();
    const timeout = window.setTimeout(() => socket.close(1006, '测试超时，请确认电脑端已启用 EMQX，并检查两端系统时间'), 25000);
    signal.addEventListener('abort', stop, { once: true });
    socket.onclose = event => {
      signal.removeEventListener('abort', stop);
      clearTimeout(timeout);
      if (samples.length !== 5) reject(new Error(event.reason || '连接已关闭'));
    };
    function ping() {
      sent = performance.now();
      socket.send(JSON.stringify({ type: 'ping', id: 'test-' + samples.length }));
    }
    socket.onmessage = ({ data }) => {
      try {
        const parsed = JSON.parse(data);
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
          if (!connected && message.type === 'welcome') {
            connected = performance.now();
            ping();
          } else if (connected && message.type === 'pong' && message.id === 'test-' + samples.length) {
            samples.push(performance.now() - sent);
            if (samples.length === 5) {
              const average = Math.round(samples.reduce((sum, n) => sum + n, 0) / samples.length);
              resolve(`握手 ${Math.round(connected - start)} ms · 5 轮平均 ${average} ms · 最高 ${Math.round(Math.max(...samples))} ms`);
              stop();
              return;
            }
            ping();
          }
        }
      } catch { socket.close(1006, '电脑响应无法解析'); }
    };
  });
}
