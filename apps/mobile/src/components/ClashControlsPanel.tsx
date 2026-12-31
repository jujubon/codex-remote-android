import { useEffect, useRef, useState } from 'react';
import { toWebSocketUrl, type RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { remoteSocketProtocols } from '../lib/RemoteSocket';
import { AssistantSelect } from './AssistantSelect';
import { ComputerCardHeading } from './ComputerCardHeading';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ComputerControlSwitch } from './DeviceTools';
import { GaugeIcon, MonitorIcon, PowerIcon, ShieldIcon, UpdateIcon } from './Icons';

type Group = { name: string; selected: string; nodes: string[]; selectable: boolean };
type Snapshot = {
  profiles?: { id: string; name: string; active: boolean }[];
  installed: boolean; ready: boolean; mode?: 'rule' | 'global' | 'direct'; tun?: boolean; system?: boolean; systemReason?: string; groups: Group[];
  pending?: { until: number; phase: 'applying' | 'verifying' | 'restoring' }; notice?: string;
};
type Change = { type: 'tun' | 'system'; enabled: boolean } | { type: 'node'; group: string; node: string } | { type: 'profile'; profile: string };
type Result = 'confirmed' | 'waiting' | 'expired' | 'unavailable';

const modeText = {
  rule: '规则模式 · 流量按规则分配',
  global: '全局模式 · 使用 GLOBAL 策略组',
  direct: '直连模式 · 流量直接连接',
};

function verify(config: RemoteConfig, id: string, signal: AbortSignal): Promise<Result> {
  if (signal.aborted) return Promise.resolve('unavailable');
  return new Promise(resolve => {
    const url = new URL(toWebSocketUrl(config.serverUrl));
    url.pathname = '/api/device/clash/verify';
    const socket = new WebSocket(url, remoteSocketProtocols(config.pairingToken));
    const done = (result: Result) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      socket.onclose = socket.onerror = null;
      socket.close();
      resolve(result);
    };
    const cancel = () => done('unavailable');
    const timer = window.setTimeout(cancel, 4500);
    signal.addEventListener('abort', cancel, { once: true });
    socket.onopen = () => socket.send(id);
    socket.onmessage = ({ data }) => done(data === 'confirmed' || data === 'expired' || data === 'waiting' ? data : 'unavailable');
    socket.onerror = socket.onclose = cancel;
  });
}

function changeTitle(change: Change) {
  if (change.type === 'profile') return '切换订阅';
  if (change.type === 'node') return '切换代理节点';
  return (change.enabled ? '开启' : '关闭') + (change.type === 'system' ? '系统代理' : 'TUN');
}

export function filterClashNodes(nodes: string[], query: string, delays: ReadonlyMap<string, number | null>, fastest: boolean) {
  const term = query.trim().toLowerCase();
  const result = nodes.filter(name => name.toLowerCase().includes(term));
  return fastest ? result.sort((a, b) => (delays.get(a) ?? Infinity) - (delays.get(b) ?? Infinity)) : result;
}

export function ClashControlsPanel({ config, connected }: { config: RemoteConfig; connected: boolean }) {
  const [status, setStatus] = useState<Snapshot>();
  const [busy, setBusy] = useState<'refresh' | 'open' | 'measure' | 'change'>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [groupName, setGroupName] = useState('');
  const [nodeName, setNodeName] = useState('');
  const [query, setQuery] = useState('');
  const [fastest, setFastest] = useState(false);
  const [measured, setMeasured] = useState(new Map<string, Map<string, number | null>>());
  const [target, setTarget] = useState<Change>();
  const scope = useRef<AbortController | null>(null);
  const changing = busy === 'change';
  const route = useRef(config);
  useEffect(() => { route.current = config; }, [config]);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => { controller.abort(); };
  }, [config.pairingToken]);

  useEffect(() => {
    if (!connected || changing) return;
    let current = true;
    let retry: number | undefined;
    const refresh = async () => {
      try {
        const value = await deviceRequest<Snapshot>(config, 'clash/status');
        if (!current) return;
        setStatus(value);
        if (value.pending) retry = window.setTimeout(() => void refresh(), 2000);
      } catch (reason) {
        if (current) setError(reason instanceof Error ? reason.message : '暂时无法读取代理状态。');
      }
    };
    void refresh();
    return () => { current = false; clearTimeout(retry); };
  }, [config, connected, changing]);

  async function update(action: 'refresh' | 'open' | 'measure') {
    setBusy(action);
    setError('');
    setMessage('');
    try {
      if (action === 'measure' && group && node) {
        // The default may be the first search result. Pin it before reordering.
        setNodeName(node);
        const { delay } = await deviceRequest<{ delay: number | null }>(route.current, 'clash/measure', { group: group.name, node });
        setMeasured(previous => new Map(previous).set(groupKey, new Map(previous.get(groupKey)).set(node, delay)));
      } else {
        setStatus(await deviceRequest<Snapshot>(route.current, action === 'open' ? 'clash/open' : 'clash/status', action === 'open' ? {} : undefined));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '暂时无法操作 Clash Verge。');
    } finally { setBusy(undefined); }
  }

  async function change(values: Change) {
    const controller = scope.current;
    if (!controller || controller.signal.aborted) return;
    setBusy('change');
    setMessage('正在更改并验证远程连接…');
    setError('');
    try {
      const initial = route.current;
      const pending = await deviceRequest<{ id?: string; unchanged?: true }>(initial, 'clash/change', values);
      if (pending.unchanged) { setMessage('已是所选状态。'); return; }
      if (!pending.id) throw new Error('电脑未确认代理更改。');
      const deadline = performance.now() + 39_000;
      while (!controller.signal.aborted && performance.now() < deadline) {
        const current = route.current;
        if (current.pairingToken !== initial.pairingToken) break;
        const result = await verify(current, pending.id, controller.signal);
        if (result === 'confirmed') { setMessage('连接验证通过，已保留更改。'); return; }
        if (result === 'expired') break;
        await new Promise(resolve => window.setTimeout(resolve, 700));
      }
      if (!controller.signal.aborted) setMessage('未能确认远程连接。电脑会尝试恢复原设置。');
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '电脑未确认代理操作。');
    } finally {
      if (!controller.signal.aborted) {
        if (values.type === 'node' || values.type === 'profile') setNodeName('');
        if (values.type === 'profile') {
          setGroupName('');
          setQuery('');
          setMeasured(new Map());
        }
        setBusy(undefined);
      }
    }
  }

  const disabled = !connected || Boolean(busy || status?.pending);
  const activeProfile = status?.profiles?.find(item => item.active);
  const defaultGroup = status?.groups.find(item => status.mode === 'rule' ? item.name !== 'GLOBAL' : item.name === 'GLOBAL');
  const group = status?.groups.find(item => item.name === groupName) ?? defaultGroup ?? status?.groups[0];
  const groupKey = JSON.stringify([activeProfile?.id, group?.name]);
  const delays = measured.get(groupKey) ?? new Map<string, number | null>();
  const filtered = filterClashNodes(group?.nodes ?? [], query, delays, fastest);
  const node = filtered.includes(nodeName) ? nodeName : filtered.find(name => name === group?.selected) ?? filtered[0];
  const ms = node ? delays.get(node) : undefined;
  const pendingText = status?.pending?.phase === 'restoring' ? '电脑正在恢复原设置…' : status?.pending ? '电脑正在处理上一次更改…' : '';

  return <>
    <section className="computer-utility clash-control-card" aria-label="Clash Verge">
      <ComputerCardHeading title="Clash Verge" icon={<MonitorIcon />}>
        <div className="clash-status-actions">
          <span className="computer-status-pill" data-tone={connected && status?.ready ? 'success' : undefined}>
            {connected && status ? status.ready ? '运行中' : status.installed ? '未启动' : '未安装' : '待确认'}
          </span>
          <button type="button" className="nav-icon-button" aria-label="刷新状态" disabled={!connected || Boolean(busy)}
            onClick={() => void update('refresh')}><UpdateIcon /></button>
        </div>
      </ComputerCardHeading>
      {status && !status.ready && <button type="button" className="primary-button clash-launch" disabled={disabled || !status.installed}
        onClick={() => void update('open')}><PowerIcon />{busy === 'open' ? '正在启动…' : '启动 Clash Verge'}</button>}
      <div className="computer-control-grid clash-toggle-grid">
        <ComputerControlSwitch label="系统代理" icon={<ShieldIcon />} checked={connected ? status?.system : undefined}
          disabled={disabled || status?.system === undefined} pending={false} onToggle={() => setTarget({ type: 'system', enabled: !status?.system })} />
        <ComputerControlSwitch label="TUN" icon={<GaugeIcon />} checked={connected ? status?.tun : undefined}
          disabled={disabled || status?.tun === undefined} pending={false} onToggle={() => setTarget({ type: 'tun', enabled: !status?.tun })} />
      </div>
      {status?.systemReason && <p className="utility-muted">{status.systemReason}</p>}
      {error && <p className="computer-feedback" role="alert">{error}</p>}
      {(pendingText || status?.notice || message) &&
        <p className="computer-feedback" role="status">{busy === 'change' ? message : pendingText || status?.notice || message}</p>}
    </section>
    {status?.ready && <section className="computer-utility clash-control-card" aria-label="订阅">
      <ComputerCardHeading title="订阅" icon={<UpdateIcon />} />
      {activeProfile ? <label className="assistant-model-field"><span>{connected ? '当前订阅' : '上次读取'}</span>
        <AssistantSelect aria-label="切换订阅" value={activeProfile.id}
          disabled={disabled || (status.profiles?.length ?? 0) < 2}
          onValueChange={profile => { if (profile !== activeProfile.id) setTarget({ type: 'profile', profile }); }}>
          {status.profiles?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </AssistantSelect>
      </label> : <p className="utility-muted">{status.profiles ? '无法识别当前订阅，请检查电脑上的订阅名称是否重复。' : '更新电脑端后可切换已有订阅。'}</p>}
    </section>}
    {group && <section className="computer-utility clash-control-card" aria-label="策略组与节点">
      <ComputerCardHeading title="策略组与节点" icon={<GaugeIcon />} />
      {connected && status?.mode && <p className="utility-muted">{modeText[status.mode]}</p>}
      <label className="assistant-model-field"><span>策略组</span>
        <AssistantSelect aria-label="策略组" value={group.name} disabled={disabled} onValueChange={value => {
          setGroupName(value);
          setQuery('');
          setNodeName('');
        }}>{status?.groups.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</AssistantSelect>
      </label>
      <p className="utility-muted">{connected ? '组内当前节点' : '组内上次读取的节点'} <strong>{group.selected}</strong></p>
      {group.selectable && <div className="clash-node-tools">
        <input type="search" aria-label="搜索节点" placeholder="搜索节点" value={query} disabled={busy === 'measure'}
          onChange={event => setQuery(event.target.value)} />
        <button type="button" className="secondary-button" aria-pressed={fastest} disabled={busy === 'measure'}
          onClick={() => setFastest(value => !value)}>{fastest ? '已测优先 ↑' : '按已测延迟'}</button>
      </div>}
      {group.selectable && !filtered.length && <p className="utility-muted" role="status">没有匹配节点，请修改搜索词。</p>}
      {group.selectable && filtered.length > 0 && <label className="assistant-model-field"><span>待切换节点</span>
        <AssistantSelect aria-label="选择节点" value={node ?? ''} disabled={disabled} onValueChange={setNodeName}>
          {filtered.map(name => <option key={name} value={name}>{name + (delays.has(name) ? delays.get(name) === null ? ' · 超时' : ' · ' + delays.get(name) + ' ms' : '')}</option>)}
        </AssistantSelect>
      </label>}
      {group.selectable && node && <div className="computer-control-grid">
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => void update('measure')}>
          {busy === 'measure' ? '正在测速…' : ms === null ? '测速超时 · 重试' : ms === undefined ? '测速' : ms + ' ms · 重测'}
        </button>
        <button type="button" className="primary-button" disabled={disabled || node === group.selected}
          onClick={() => setTarget({ type: 'node', group: group.name, node })}>切换节点</button>
      </div>}
    </section>}
    {target && <ConfirmationDialog key={JSON.stringify(target)} title={changeTitle(target) + '？'} icon={<ShieldIcon />}
      confirmLabel="确认更改" disabled={disabled}
      onClose={() => setTarget(current => current === target ? undefined : current)}
      onConfirm={() => { void change(target); }}>
      {target.type === 'node' && <p>{target.group} → {target.node}</p>}
      {target.type === 'profile' && <p>{activeProfile?.name} → {status?.profiles?.find(item => item.id === target.profile)?.name}</p>}
      <p>电脑会验证手机能否重新连上。验证超时后，电脑会尝试恢复原设置。</p>
    </ConfirmationDialog>}
  </>;
}
