import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteSocket, REVOKED_CONNECTION } from '../src/lib/RemoteSocket';
import { linkIntervals, setPowerSaving, statusInterval } from '../src/lib/connectionPacing';
import { EmqxSocket } from '../src/lib/emqx';
import { normalizeEmqxHost } from '../src/lib/configStore';
vi.mock('../src/lib/emqx', () => ({
  EmqxSocket: class extends TestWebSocket {
    constructor() { super('mqtt'); }
    activate = vi.fn();
  },
}));
import { discoverLanUrl, supportsLanDiscovery, verifyLocalRoute } from '../src/lib/localRoute';
import type { ClientMessage, ServerMessage } from '../src/types/protocol';

vi.mock('../src/lib/localRoute', () => ({
  discoverLanUrl: vi.fn(),
  supportsLanDiscovery: vi.fn(),
  verifyLocalRoute: vi.fn(),
}));

const TestWebSocket = vi.hoisted(() => class TestWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly instances: TestWebSocket[] = [];

  readyState = TestWebSocket.CONNECTING;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason?: string }) => void;
  sent: ClientMessage[] = [];
  close = vi.fn(() => { this.readyState = 3; });

  constructor(readonly url: string) {
    TestWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  receive(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  welcome() {
    this.readyState = TestWebSocket.OPEN;
    this.onopen?.();
    this.receive({ type: 'welcome', serverId: 'test', codexReady: true, version: '0.9.12' });
  }
});

function connectedSocket() {
  const onStats = vi.fn();
  const onResume = vi.fn();
  const onPhase = vi.fn();
  const client = new RemoteSocket({
    serverUrl: 'https://remote.example', token: 'test-token',
    onResume, onPhase, onStats, onMessage: vi.fn(),
  });
  client.connect();
  const socket = TestWebSocket.instances[0];
  socket.welcome();
  return { client, socket, onResume, onPhase, onStats };
}

describe('RemoteSocket foreground recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    TestWebSocket.instances.length = 0;
    vi.stubGlobal('WebSocket', TestWebSocket);
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('document', { hidden: false });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval }));
  });

  afterEach(() => {
    setPowerSaving(false);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('backs off across brief welcomes and limits opens until a stable pong, without replaying writes', () => {
    const { client, socket, onPhase, onStats } = connectedSocket();
    const open = { type:'thread.open', threadId:'long', historyLimit:20, knownTurnIds:['previous'] } as const;
    const request: ClientMessage = { ...open, knownTurnIds: [...open.knownTurnIds] };
    client.send({ type:'turn.start', threadId:'long', text:'private' });
    socket.onclose?.({ code:1006, reason:'wss://private.example/secret' });
    expect(JSON.stringify([onStats.mock.calls, onPhase.mock.calls])).not.toContain('private');
    expect(onStats.mock.lastCall?.[0].disconnectReason).toContain('1006');
    for (const [attempt, wait] of [800, 1600, 3200].entries()) {
      vi.advanceTimersByTime(wait - 1);
      expect(TestWebSocket.instances).toHaveLength(attempt + 1);
      vi.advanceTimersByTime(401);
      const next = TestWebSocket.instances[attempt + 1];
      next.welcome();
      expect(next.sent).toEqual([]);
      client.send(request);
      expect(next.sent).toEqual([{ ...request, historyDetails:true, historyLimit:attempt === 0 ? 20 : 2 }]);
      if (attempt < 2) next.onclose?.({ code:1006 });
    }
    const stable = TestWebSocket.instances[3];
    vi.advanceTimersByTime(20_000);
    const ping = stable.sent.at(-1);
    if (ping?.type !== 'ping') throw new Error('expected heartbeat');
    stable.receive({ type:'pong', id:'stale' });
    expect(onStats.mock.lastCall?.[0].lightHistory).toBe(true);
    stable.receive({ type:'pong', id:ping.id });
    expect(onStats.mock.lastCall?.[0].lightHistory).toBe(false);
    client.send(request);
    expect(stable.sent.at(-1)).toMatchObject({ historyLimit:20 });
    stable.onclose?.({ code:1006 });
    vi.advanceTimersByTime(1200);
    expect(TestWebSocket.instances).toHaveLength(5);
    client.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [1013, 'send queue full', '电脑发送队列已满', true],
    [1013, 'send queue timeout', '电脑发送超时', true],
    [1009, '', '单条消息过大', true],
    [1011, 'send failed', '电脑发送失败', false],
  ] as const)('records a safe cause for %i %s and reduces known oversize loads immediately', (code, reason, label, light) => {
    const { client, socket, onStats } = connectedSocket();
    socket.onclose?.({ code, reason });
    expect(onStats.mock.lastCall?.[0]).toMatchObject({ disconnectReason:label, lightHistory:light });
    vi.advanceTimersByTime(1200);
    const next = TestWebSocket.instances[1];
    next.welcome();
    client.send({type:'thread.open',threadId:'test',historyLimit:1});
    expect(next.sent.at(-1)).toMatchObject({ historyLimit:1 });
    expect(onStats.mock.lastCall?.[0].disconnectReason).toBeUndefined();
    client.disconnect();
  });

  it('does not count manual or network switches as failures', () => {
    const { client, onStats } = connectedSocket();
    client.retry();
    expect(onStats.mock.lastCall?.[0].disconnectReason).toBe('手动重连');
    TestWebSocket.instances[1].welcome();
    client.networkChanged({ id:'next', cellular:true });
    expect(onStats.mock.lastCall?.[0].disconnectReason).toBe('手机网络切换');
    const next = TestWebSocket.instances[2];
    next.welcome();
    client.send({type:'thread.open',threadId:'test',historyLimit:20});
    expect(next.sent.at(-1)).toMatchObject({ historyLimit:20 });
    client.disconnect();
  });

  it('uses lightweight openings over EMQX fallback and handles early pongs without leaving recovery', () => {
    const onStats = vi.fn();
    const client = new RemoteSocket({serverUrl:'https://remote.example', token:'test-token', emqxHost:'mock.emqxsl.cn',
      routeMode:'smart', onStats, onPhase:vi.fn(), onMessage:vi.fn()});
    client.connect();
    for (let i = 0; i < 3; i++) {
      const primary = TestWebSocket.instances[i * 2];
      expect(primary.url).toBe('wss://remote.example/ws');
      primary.onclose?.({code:1006});
      const next = TestWebSocket.instances[i * 2 + 1];
      expect(next).toBeInstanceOf(EmqxSocket);
      next.welcome();
      for (const id of ['route-0','route-1']) next.receive({type:'pong',id});
      client.resume();
      const ping = next.sent.at(-1);
      if (ping?.type !== 'ping') throw new Error('expected resume probe');
      next.receive({type:'pong',id:ping.id});
      client.send({type:'thread.open',threadId:'test',historyLimit:20});
      expect(next.sent.at(-1)).toMatchObject({ historyLimit:i === 2 ? 2 : 6 });
      if (i < 2) {
        next.onclose?.({code:1006});
        vi.advanceTimersByTime(i ? 2000 : 1200);
      }
    }
    expect(onStats.mock.lastCall?.[0].lightHistory).toBe(true);
    client.disconnect();
  });

  it('in saving mode waits for normal failures and confirmed MQTT pongs, then retries without replay', async () => {
    const onPhase = vi.fn(), onEmqx = vi.fn();
    const socket = new RemoteSocket({ serverUrl: 'https://remote.example', backupUrl: 'https://other.example',
      token: 'test-token', onPhase, onMessage: vi.fn(), onEmqx, emqxHost: 'mock.emqxsl.cn', routeMode:'save' });
    expect(normalizeEmqxHost(' Mock.emqxsl.cn ')).toBe('mock.emqxsl.cn');
    expect(() => normalizeEmqxHost('host.emqxsl.cn.evil.example')).toThrow();
    vi.mocked(verifyLocalRoute).mockResolvedValue(true);
    socket.connect();
    expect(TestWebSocket.instances.map(item => item.url)).toEqual(['wss://remote.example/ws']);
    TestWebSocket.instances[0].onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(0);
    expect(TestWebSocket.instances[1].url).toBe('wss://other.example/ws');
    TestWebSocket.instances[1].onclose?.({ code: 1006 });
    const backup = TestWebSocket.instances[2];
    expect(backup).toBeInstanceOf(EmqxSocket);
    expect(socket.send({ type:'ping' })).toBe(false);
    expect(onEmqx).not.toHaveBeenCalled();
    backup.welcome();
    expect(socket.send({type:'ping'})).toBe(false);
    backup.receive({type:'pong',id:'route-0'});
    backup.receive({type:'pong',id:'route-1'});
    expect(onEmqx).toHaveBeenLastCalledWith(true);
    expect(socket.serverUrl).toBe('https://remote.example');
    expect(socket.send({ type:'ping' })).toBe(true);
    socket.retry();
    expect(backup.close).toHaveBeenCalledOnce();
    const primary = TestWebSocket.instances[3];
    primary.welcome();
    expect(primary.url).toBe('wss://remote.example/ws');
    primary.receive({type:'pong',id:'route-0'});
    primary.receive({type:'pong',id:'route-1'});
    await vi.advanceTimersByTimeAsync(710);
    expect(primary.sent.map(m => m.type)).toEqual(['ping','ping']);
    expect(onEmqx).toHaveBeenLastCalledWith(false);
    socket.disconnect();
  });

  it('races authenticated candidates and commits only the faster connection', async () => {
    const onMessage = vi.fn(), onEmqx = vi.fn();
    const client = new RemoteSocket({serverUrl:'https://remote.example', token:'test-token',
      emqxHost:'mock.emqxsl.cn', onPhase:vi.fn(), onMessage, onEmqx});
    client.connect();
    const primary = TestWebSocket.instances[0];
    primary.welcome();
    await vi.advanceTimersByTimeAsync(250);
    const relay = TestWebSocket.instances[1];
    relay.welcome();
    primary.receive({type:'pong',id:'route-0'});
    for (const id of ['route-0','route-1']) {
      await vi.advanceTimersByTimeAsync(45);
      relay.receive({type:'pong',id});
    }
    expect(client.send({type:'threads.list'})).toBe(false);
    await vi.advanceTimersByTimeAsync(160);
    primary.receive({type:'pong',id:'route-1'});
    expect(onEmqx).toHaveBeenLastCalledWith(true);
    expect(primary.close).toHaveBeenCalledOnce();
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(client.send({type:'threads.list'})).toBe(true);
    expect(primary.sent.map(m=>m.type)).toEqual(['ping','ping']);
    expect(relay.sent.at(-1)?.type).toBe('threads.list');
    client.disconnect();
  });

  it.each(['slow', 'timeout', 'failure'] as const)('finishes manual primary diagnostics after a fast relay: %s', async outcome => {
    const onStats = vi.fn();
    const client = new RemoteSocket({ serverUrl: 'https://remote.example', token: 'test',
      emqxHost: 'mock.emqxsl.cn', onStats, onPhase: vi.fn(), onMessage: vi.fn() });
    client.networkChanged({ id: 'cell', cellular: true });
    client.connect();
    const first = TestWebSocket.instances[0]!;
    first.welcome();
    first.receive({ type: 'pong', id: 'route-0' });
    first.receive({ type: 'pong', id: 'route-1' });
    client.optimize();
    const [, primary, relay] = TestWebSocket.instances;
    relay!.welcome();
    for (let i = 0; i < 3; i++) relay!.receive({ type: 'pong', id: 'route-' + i });
    await vi.advanceTimersByTimeAsync(4100);
    expect(onStats.mock.lastCall?.[0].testing).toBe(true);
    expect(first.close).not.toHaveBeenCalled();
    expect(primary!.close).not.toHaveBeenCalled();
    if (outcome === 'slow') {
      primary!.welcome();
      for (let i = 0; i < 3; i++) primary!.receive({ type: 'pong', id: 'route-' + i });
    } else if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(7000);
    else primary!.onclose?.({ code: 1006 });
    expect(onStats.mock.lastCall?.[0]).toMatchObject({ testing: false,
      rtt: { primary: outcome === 'slow' ? expect.any(Number) : outcome === 'timeout' ? 'timeout' : null,
        emqx: expect.any(Number) } });
    client.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels stale candidates when the network changes, and normal mode never contacts MQTT', async () => {
    const client = new RemoteSocket({serverUrl:'https://remote.example', token:'test',
      routeMode:'normal', emqxHost:'mock.emqxsl.cn', onPhase:vi.fn(), onMessage:vi.fn()});
    client.connect();
    client.networkChanged({id:'changed', cellular:true});
    expect(TestWebSocket.instances[0].close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(500);
    expect(TestWebSocket.instances.map(s=>s.url)).toEqual(['wss://remote.example/ws','wss://remote.example/ws']);
    client.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the current connection and catches up once after the matching pong', () => {
    const { client, socket, onResume, onPhase } = connectedSocket();
    client.suspend();
    client.resume();
    client.resume();
    expect(socket.sent).toHaveLength(1);
    const ping = socket.sent[0];
    if (ping.type !== 'ping') throw new Error('expected a foreground ping');
    socket.receive({ type: 'pong', id: 'stale' });
    expect(onResume).not.toHaveBeenCalled();
    socket.receive({ type: 'pong', id: ping.id });
    socket.receive({ type: 'pong', id: ping.id });
    vi.advanceTimersByTime(6_000);

    expect(onResume).toHaveBeenCalledTimes(1);
    expect(socket.close).not.toHaveBeenCalled();
    expect(onPhase.mock.calls.map(([phase]) => phase)).toEqual(['connecting', 'connected']);
    client.disconnect();
  });

  it('retains a normal cadence until a verified stable minute and immediately restores it after interaction', () => {
    setPowerSaving(true);
    const { client, socket } = connectedSocket();
    function pong() {
      const last = socket.sent.at(-1);
      if (last?.type !== 'ping') throw new Error('missing heartbeat');
      socket.receive({ type: 'pong', id: last.id });
    }
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(20_000);
      pong();
    }
    vi.advanceTimersByTime(39_999);
    expect(socket.sent).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(socket.sent).toHaveLength(4);
    pong();
    client.send({ type: 'thread.open', threadId: 't' });
    vi.advanceTimersByTime(20_000);
    expect(socket.sent).toHaveLength(6);
    pong();
    client.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops route and heartbeat timers while hidden and probes the same session once on return', () => {
    const visibility = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', visibility);
    const { client, socket, onResume } = connectedSocket();
    visibility.hidden = true;
    visibility.dispatchEvent(new Event('visibilitychange'));
    setPowerSaving(true);
    vi.advanceTimersByTime(180_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(socket.sent).toEqual([]);
    visibility.hidden = false;
    visibility.dispatchEvent(new Event('visibilitychange'));
    client.resume();
    expect(socket.sent).toHaveLength(1);
    const ping = socket.sent[0]!;
    if (ping.type !== 'ping') throw new Error('missing foreground check');
    socket.receive({ type: 'pong', id: ping.id });
    expect(onResume).toHaveBeenCalledTimes(1);
    client.disconnect();
    visibility.dispatchEvent(new Event('visibilitychange'));
    setPowerSaving(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not wake a suspended WebView after failure, power or network changes and never repeats a write', () => {
    const { client, socket } = connectedSocket();
    client.send({ type: 'turn.start', threadId: 't', text: 'fixture' });
    socket.onclose?.({ code: 1006 });
    client.suspend();
    client.networkChanged({ id: 'mobile', cellular: true });
    setPowerSaving(true);
    vi.advanceTimersByTime(300_000);
    expect(TestWebSocket.instances).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    client.resume();
    expect(TestWebSocket.instances).toHaveLength(2);
    const fresh = TestWebSocket.instances[1]!;
    fresh.welcome();
    expect(fresh.sent).toEqual([]);
    client.disconnect();
  });

  it('retains fast device checks during casting and power operations but backs off repeated failures', () => {
    expect(statusInterval(true, 8, true)).toBe(5000);
    expect(statusInterval(false, 0, true)).toBe(120000);
    expect(statusInterval(false, 0, false)).toBe(60000);
    expect(statusInterval(false, 1, true)).toBe(5000);
    expect(statusInterval(false, 9, false)).toBe(30000);
    expect(statusInterval(false, 9, true)).toBe(60000);
    expect(linkIntervals(true, false)).toEqual({ heartbeat: 30000, lan: 30000 });
    expect(linkIntervals(true, true)).toEqual({ heartbeat: 40000, lan: 45000 });
  });

  it('reconnects once when the old connection stops returning pongs', () => {
    const { client, socket, onResume, onPhase } = connectedSocket();
    client.resume();
    vi.advanceTimersByTime(10_000);
    expect(TestWebSocket.instances).toHaveLength(2);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(onResume).not.toHaveBeenCalled();
    expect(onPhase).toHaveBeenLastCalledWith('reconnecting', '正在连接远程入口');

    client.resume();
    expect(TestWebSocket.instances).toHaveLength(2);
    TestWebSocket.instances[1].welcome();
    expect(onPhase).toHaveBeenLastCalledWith('connected', undefined);
  });

  it('cancels a pending foreground probe while suspended and ignores its late pong', () => {
    const { client, socket, onResume } = connectedSocket();
    client.resume();
    const oldPing = socket.sent[0];
    if (oldPing.type !== 'ping') throw new Error('expected a foreground ping');
    client.suspend();
    vi.advanceTimersByTime(25_000);
    expect(socket.close).not.toHaveBeenCalled();
    expect(socket.sent).toHaveLength(1);

    client.resume();
    const newPing = socket.sent[1];
    if (newPing.type !== 'ping') throw new Error('expected a new foreground ping');
    socket.receive({ type: 'pong', id: oldPing.id });
    expect(onResume).not.toHaveBeenCalled();
    socket.receive({ type: 'pong', id: newPing.id });
    expect(onResume).toHaveBeenCalledOnce();
  });

  it('retries a cross-network socket that never receives its welcome', () => {
    const client = new RemoteSocket({
      serverUrl: 'https://remote.example', token: 'test-token', onPhase: vi.fn(), onMessage: vi.fn(),
    });
    client.connect();
    vi.advanceTimersByTime(26_000);
    expect(TestWebSocket.instances).toHaveLength(2);
    expect(TestWebSocket.instances[0].close).toHaveBeenCalledOnce();
  });

  it('discovers LAN without a public connection, follows DHCP changes, and returns to the fixed domain', async () => {
    vi.mocked(supportsLanDiscovery).mockReturnValue(true);
    const first = 'http://192.168.20.25:18788';
    const second = 'http://192.168.20.26:18788';
    let reachable: string | undefined = first;
    vi.mocked(discoverLanUrl).mockImplementation(async () => reachable);
    vi.mocked(verifyLocalRoute).mockImplementation(async candidate => candidate === reachable);
    const client = new RemoteSocket({
      serverUrl: 'https://remote.example', token: 'test-token', onPhase: vi.fn(), onMessage: vi.fn(),
    });
    client.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(TestWebSocket.instances.map(socket => socket.url)).toEqual(['ws://192.168.20.25:18788/ws']);
    TestWebSocket.instances[0].welcome();
    expect(client.serverUrl).toBe(first);

    reachable = second;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(TestWebSocket.instances[1].url).toBe('ws://192.168.20.26:18788/ws');
    TestWebSocket.instances[1].welcome();
    expect(client.serverUrl).toBe(second);

    reachable = undefined;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(TestWebSocket.instances[1].close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(TestWebSocket.instances[2].url).toBe('wss://remote.example/ws');
  });

  it('uses a verified independent route after the main tunnel times out and stays on it', async () => {
    vi.mocked(supportsLanDiscovery).mockReturnValue(true);
    const backup = 'https://computer.example.ts.net:8443';
    vi.mocked(verifyLocalRoute).mockResolvedValue(true);
    const client = new RemoteSocket({
      serverUrl: 'https://remote.example', backupUrl: backup, token: 'test-token', onPhase: vi.fn(), onMessage: vi.fn(),
    });
    client.connect();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(verifyLocalRoute).toHaveBeenCalledWith(backup, 'test-token', 3_000);
    expect(TestWebSocket.instances.map(socket => socket.url)).toEqual(['wss://remote.example/ws', 'wss://computer.example.ts.net:8443/ws']);
    TestWebSocket.instances[1].welcome();
    expect(client.serverUrl).toBe(backup);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(TestWebSocket.instances).toHaveLength(2);
  });

  it('revalidates a recently working fallback first, then returns to primary if proof fails', async () => {
    const backupUrl = 'https://backup.example';
    const client = new RemoteSocket({ serverUrl: 'https://remote.example', backupUrl,
      token: 'test-token', onPhase: vi.fn(), onMessage: vi.fn() });
    vi.mocked(verifyLocalRoute).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    client.connect();
    TestWebSocket.instances[0].onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(0);
    TestWebSocket.instances[1].welcome();
    TestWebSocket.instances[1].onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1300);
    expect(verifyLocalRoute).toHaveBeenCalledTimes(2);
    expect(TestWebSocket.instances.map(s => s.url)).toEqual([
      'wss://remote.example/ws', 'wss://backup.example/ws', 'wss://remote.example/ws',
    ]);
    client.disconnect();
  });

  it('rejects an unproved backup, retries immediately on demand and stops after explicit revocation', async () => {
    const onPhase = vi.fn();
    const client = new RemoteSocket({
      serverUrl: 'https://remote.example', backupUrl: 'https://other.example', token: 'test-token', onPhase, onMessage: vi.fn(),
    });
    vi.mocked(verifyLocalRoute).mockResolvedValue(false);
    client.connect();
    TestWebSocket.instances[0].onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(0);
    expect(TestWebSocket.instances).toHaveLength(1);
    expect(onPhase.mock.lastCall?.[1]).toContain('未通过配对验证');
    client.retry();
    client.retry();
    expect(TestWebSocket.instances).toHaveLength(2);
    TestWebSocket.instances[1].onclose?.({ code: 4403 });
    client.retry();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(TestWebSocket.instances).toHaveLength(2);
    expect(onPhase).toHaveBeenLastCalledWith('error', REVOKED_CONNECTION);
  });

  it('leaves the old LAN socket immediately when Android switches to cellular without a browser offline event', async () => {
    const lan = 'http://192.168.20.25:18788';
    vi.mocked(supportsLanDiscovery).mockReturnValue(true);
    vi.mocked(discoverLanUrl).mockResolvedValue(lan);
    vi.mocked(verifyLocalRoute).mockResolvedValue(true);
    const client = new RemoteSocket({
      serverUrl: 'https://remote.example', localUrl: lan, token: 'test-token', onPhase: vi.fn(), onMessage: vi.fn(),
    });
    client.networkChanged({ id: 'wifi-1', cellular: false });
    client.connect();
    await vi.advanceTimersByTimeAsync(0);
    const [local] = TestWebSocket.instances;
    local.welcome();
    expect(client.serverUrl).toBe(lan);
    vi.mocked(verifyLocalRoute).mockClear();
    client.networkChanged({ id: 'mobile-1', cellular: true });
    client.networkChanged({ id: 'mobile-1', cellular: true });
    expect(local.close).toHaveBeenCalledOnce();
    expect(TestWebSocket.instances).toHaveLength(2);
    expect(TestWebSocket.instances[1].url).toBe('wss://remote.example/ws');
    await vi.advanceTimersByTimeAsync(18_000);
    TestWebSocket.instances[1].welcome();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(verifyLocalRoute).not.toHaveBeenCalled();
    expect(client.serverUrl).toBe('https://remote.example');
  });

  it('signals that HTTPS quota can be attempted after the WebSocket routes fail', async () => {
    const onRemoteUnavailable = vi.fn();
    const client = new RemoteSocket({
      serverUrl: 'https://remote.example', token: 'test-token', onPhase: vi.fn(), onMessage: vi.fn(), onRemoteUnavailable,
    });
    client.connect();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onRemoteUnavailable).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_001);
    expect(onRemoteUnavailable).toHaveBeenCalledOnce();
  });
});
