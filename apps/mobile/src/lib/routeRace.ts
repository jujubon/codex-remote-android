import { isServerMessage, type ServerMessage, type EmqxTraffic } from '../types/protocol';
import type { EmqxSocket } from './emqx';
import { budget, preferRelay, type Kind, type Mode, type RouteStats } from './routePolicy';

export type Route = { kind: Kind; url: string };
export type Candidate = Route & { socket: WebSocket | EmqxSocket; messages: ServerMessage[]; rtt?: number };
type RaceOptions = {
  mode: Mode;
  signal: AbortSignal;
  stats: RouteStats;
  update: (stats: RouteStats) => void;
  connect: (route: Route) => Candidate['socket'];
  finish: (candidate?: Candidate, reason?: string) => void;
  revoked: () => void;
  measure?: boolean;
};

// Only send pings before the winner is committed. Keep the winner's welcome
// and reconciliation frames in order, and never deliver a losing socket's data.
export function raceRoutes(routes: {kind: Kind; url: string | Promise<string | undefined>}[], options: RaceOptions) {
  const { signal, mode, stats } = options;
  const candidates = new Set<Candidate>();
  const timers = new Set<number>();
  const pending = new Set(routes.map(r => r.kind));
  let done = false, settling = false;
  let startRelay: (() => void) | undefined;
  let lastReason = '';
  function later(fn: () => void, ms: number) {
    const timer = window.setTimeout(() => { timers.delete(timer); if (!done) fn(); }, ms);
    timers.add(timer);
  }
  function cleanup(winner?: Candidate) {
    done = true;
    signal.removeEventListener('abort', cancel);
    for (const timer of timers) window.clearTimeout(timer);
    for (const item of candidates) {
      item.socket.onmessage = null;
      item.socket.onclose = null;
      if (item !== winner) item.socket.close();
    }
  }
  function cancel() {
    cleanup();
    for (const kind of pending) stats.rtt[kind] = 'skipped';
    stats.testing = false;
    report();
  }
  function report() { options.update({ ...stats, rtt: { ...stats.rtt } }); }
  function select() {
    if (done) return;
    for (const kind of pending) stats.rtt[kind] = options.measure ? 'timeout' : 'skipped';
    const ready = [...candidates].filter(c => c.rtt !== undefined && c.socket.readyState === WebSocket.OPEN)
      .sort((a,b) => a.rtt! - b.rtt!);
    const local = ready.find(c => c.kind === 'local');
    const normal = ready.find(c => c.kind !== 'emqx');
    const mqtt = ready.find(c => c.kind === 'emqx');
    const winner = local ?? (normal && mqtt && preferRelay(normal.rtt!,mqtt.rtt!,mode,budget(stats.traffic).tier)
      ? mqtt : normal ?? mqtt);
    cleanup(winner);
    stats.testing = false;
    report();
    options.finish(winner, lastReason);
  }
  function evaluate() {
    if (done) return;
    const tier = budget(stats.traffic).tier;
    const normalPending = [...pending].some(k => k !== 'emqx');
    if (!normalPending && ![...candidates].some(c => c.kind !== 'emqx')) startRelay?.();
    if (done) return;
    const ready = [...candidates].filter(c => c.rtt !== undefined);
    if (!pending.size || (!options.measure && ready.some(c => c.kind === 'local'))) return select();
    // Manual tests keep the current socket live. Give every enabled route its
    // own handshake + three-ping deadline, even if another route is fast.
    if (options.measure) return;
    if (!ready.length || settling) return;
    if (!normalPending && ready.some(c => c.kind !== 'emqx'
        && (mode === 'save' || tier >= 3 || (mode === 'smart' && c.rtt! < 100)))) return select();
    settling = true;
    later(() => {
      settling = false;
      if ([...candidates].some(c => c.rtt !== undefined)) select();
    }, 700);
  }
  function fail(kind: Kind, candidate?: Candidate, reason?: string, timedOut = false) {
    if (done) return;
    pending.delete(kind);
    if (reason) lastReason = reason;
    stats.rtt[kind] = timedOut ? 'timeout' : null;
    if (candidate) {
      candidates.delete(candidate);
      candidate.socket.onclose = null;
      candidate.socket.close();
    }
    report();
    evaluate();
  }
  function launch(kind: Kind, url?: string) {
    if (done) return;
    if (!url) return fail(kind);
    let socket: Candidate['socket'];
    try { socket = options.connect({ kind, url }); }
    catch { return fail(kind); }
    const item: Candidate = { kind, url, socket, messages: [] };
    candidates.add(item);
    let welcome = false, sent = 0, size = 0;
    const samples: number[] = [];
    const id = () => 'route-' + samples.length;
    function ping() {
      sent = performance.now();
      socket.send(JSON.stringify({ type: 'ping', id: id() }));
    }
    socket.onclose = (event: { code: number; reason?: string }) => {
      if (done) return;
      if (event.code === 4403) { cleanup(); options.revoked(); return; }
      fail(kind,item,kind === 'emqx' ? event.reason : undefined);
    };
    socket.onmessage = (event: { data: unknown }) => {
      if (done || !candidates.has(item)) return;
      try {
        const raw = String(event.data);
        size += raw.length;
        if (size > 8_388_608) return fail(kind,item);
        const value = JSON.parse(raw);
        for (const msg of Array.isArray(value) ? value : [value]) {
          if (!isServerMessage(msg)) continue;
          if ((msg.type === 'welcome' || msg.type === 'pong') && msg.emqxTraffic)
            rememberTraffic(stats, msg.emqxTraffic);
          if (msg.type === 'pong') {
            if (welcome && item.rtt === undefined && msg.id === id()) {
              samples.push(performance.now()-sent);
              if (samples.length < (options.measure ? 3 : 2)) ping();
              else {
                item.rtt = Math.max(1,Math.round(samples.reduce((a,b)=>a+b,0)/samples.length));
                stats.rtt[kind] = item.rtt;
                pending.delete(kind);
              }
            }
          } else {
            item.messages.push(msg);
            if (!welcome && msg.type === 'welcome') { welcome = true; ping(); }
          }
        }
        if (item.rtt !== undefined) { report(); evaluate(); }
      } catch { fail(kind,item); }
    };
    later(() => {
      if (candidates.has(item) && item.rtt === undefined) fail(kind,item,undefined,true);
    }, kind === 'local' ? 2600 : kind === 'emqx' ? 20000 : 11000);
  }
  if (signal.aborted) return;
  signal.addEventListener('abort', cancel, { once:true });
  stats.testing = true;
  stats.rtt = {};
  report();
  for (const route of routes) {
    const url = route.url;
    if (typeof url !== 'string') {
      void url.then(value => launch(route.kind,value), () => fail(route.kind));
    } else if (route.kind === 'emqx' && !options.measure && mode !== 'mqtt') {
      startRelay = () => { startRelay = undefined; launch('emqx',url); };
      const tier = budget(stats.traffic).tier;
      if (tier < 3 && mode !== 'save') later(() => startRelay?.(), tier >= 2 ? 1150 : mode === 'fast' ? 0 : 250);
    } else launch(route.kind,url);
  }
  if (!done) later(select, 32000);
}

export function rememberTraffic(stats: RouteStats, next: EmqxTraffic) {
  if (typeof next.month !== 'string' || !Number.isSafeInteger(next.bytes) || next.bytes < 0) return;
  if (!stats.traffic || next.month !== stats.traffic.month || next.bytes >= stats.traffic.bytes)
    stats.traffic = next;
}
