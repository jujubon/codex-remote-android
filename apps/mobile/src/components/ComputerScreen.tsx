import { TransferContext } from '../hooks/useTransferDesk';
import { useContext, useEffect, useId, useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { normalizeLocalUrl, type RemoteConfig } from '../lib/configStore';
import type { CodexCompatibility, ConnectionPhase, DeviceAccess } from '../types/protocol';
import { useDeviceStatus } from '../hooks/useDeviceStatus';
import { ConnectionStatus } from './ConnectionStatus';
import { ConnectionBeacon } from './ConnectionBeacon';
import { PhoneReader } from './CrossNetworkReader';
import './computer-sections.css';
import type { RoutePoint } from '../lib/sessionTools';
import { RouteTimeline } from './SessionTools';
import { DeviceTools } from './DeviceTools';
import { ArrowLeftIcon, BellIcon, ChevronDownIcon, ChevronRightIcon, ExperimentIcon, FolderIcon, GaugeIcon, MonitorIcon, SettingsIcon, ShieldIcon, UpdateIcon } from './Icons';
import type { InboxFile } from '../lib/deviceTools';
import { compareReleaseVersions, type StartupUpdate } from '../lib/updates';
import { cacheScope } from '../lib/remoteCache';
import { ConnectionDiagnostics, UpdatePanel } from './ComputerUtilities';
import { DisclosurePanel } from './DisclosurePanel';
import { InboxPanel } from './InboxPanel';
import { ComputerCardHeading } from './ComputerCardHeading';
import { ClashControlsPanel } from './ClashControlsPanel';
import { EmqxDiagnostics } from './EmqxDiagnostics';
import type { Mode, RouteStats } from '../lib/routePolicy';
import { NotificationSettingsSheet } from './NotificationSettingsSheet';
import { CodexConnectionDetails } from './CodexConnectionDetails';
import { ExperimentPanel } from './ExperimentPanel';
import { isPairedDeviceToken } from '../lib/devicePairing';

const permissionLabels = { chat: '聊天', approvals: '审批', files: '文件', control: '电脑控制' } as const;
export type ComputerSection = 'transfer' | 'reader' | 'connection' | 'clash' | 'experiments';
const computerSections = { transfer: '文件中心与剪贴板', reader: '手机投屏', connection: '连接详情', clash: '代理控制', experiments: '实验管理' };

function ConnectionSettings({ onSettings }: { onSettings: () => void }) {
  const [notifications, showNotifications] = useState(false);
  return <>
    <div className="connection-settings-links">
      <button type="button" onClick={onSettings}>
        <SettingsIcon aria-hidden="true" /><span>连接设置</span><ChevronRightIcon aria-hidden="true" />
      </button>
      {Capacitor.getPlatform() === 'android' && <button type="button" aria-haspopup="dialog" onClick={() => showNotifications(true)}>
        <BellIcon aria-hidden="true" /><span>通知设置</span><ChevronRightIcon aria-hidden="true" />
      </button>}
    </div>
    {notifications && <NotificationSettingsSheet paired onClose={() => showNotifications(false)} />}
  </>;
}

export function ComputerScreen({ config, connectionUrl, usingEmqx, lastConnectedAt, phase, detail, codexCompatibility, deviceAccess, canControl = true, canTransfer = true,
  section, onSection, backLabel, returningToOverview, checkSync, onUseInbox, deleteAttachmentsAfterTurn, onChangeAttachmentCleanup, routeStats, routeLog, onMode, onOptimize,
  onReconnect, onSettings, hostVersion, updatesExpanded, onToggleUpdates, requestedUpdate, onUpdateStarted }: {
  config: RemoteConfig;
  connectionUrl?: string;
  usingEmqx?: boolean;
  routeStats?: RouteStats;
  routeLog?: RoutePoint[];
  onMode?: (mode: Mode) => Promise<void>;
  onOptimize?: () => void;
  lastConnectedAt?: number;
  phase: ConnectionPhase;
  detail: string;
  codexCompatibility?: CodexCompatibility;
  deviceAccess?: DeviceAccess;
  canControl?: boolean;
  canTransfer?: boolean;
  section?: ComputerSection;
  onSection: (section?: ComputerSection) => void;
  backLabel: string;
  returningToOverview: boolean;
  checkSync: () => Promise<void>;
  onUseInbox?: (files: InboxFile[]) => void;
  onReconnect: () => void;
  onSettings: () => void;
  hostVersion: string;
  updatesExpanded: boolean;
  onToggleUpdates: () => void;
  requestedUpdate?: StartupUpdate;
  onUpdateStarted: () => void;
  deleteAttachmentsAfterTurn?: boolean;
  onChangeAttachmentCleanup: (enabled: boolean) => Promise<void>;
}) {
  const active = connectionUrl || config.serverUrl;
  const endpoint = usingEmqx ? config.emqxHost ?? '' : URL.canParse(active) ? new URL(active).host : '';
  const deviceConfig = useMemo(() => active === config.serverUrl ? config : { ...config, serverUrl: active }, [config, active]);
  const connected = phase === 'connected';
  const transfers = useContext(TransferContext);
  const [inboxRevision, setInboxRevision] = useState(0);
  const scope = cacheScope(config.serverUrl, config.pairingToken);
  // A reconnect may use the same address. Keep batch state, invalidate actions taken on the old connection.
  const route = JSON.stringify([active, usingEmqx, lastConnectedAt]);
  const routeLabel = useMemo(() => {
    if (usingEmqx) return 'EMQX 备用通道';
    if (active === config.backupUrl) return '备用远程连接';
    const address = active.replace(/^ws(s?):/i, 'http$1:');
    try { if (normalizeLocalUrl(address)) return '局域网直连'; } catch { /* Non-LAN address. */ }
    return /^(http|ws):\/\//i.test(active) ? '直连' : '固定域名';
  }, [active, config.backupUrl, usingEmqx]);
  const transferTitle = canControl && canTransfer ? '文件中心与剪贴板' : canTransfer ? '文件中心' : '剪贴板';
  const owner = !deviceAccess && !isPairedDeviceToken(config.pairingToken);
  const restricted = section === 'experiments' ? !owner : section === 'transfer' ? !canControl && !canTransfer : (section === 'reader' || section === 'clash') && !canControl;
  const { status, updateStatus, failed, retry, checkedAt, live } = useDeviceStatus(deviceConfig, connected, section === 'reader');
  const updatesId = useId();
  useEffect(() => {
    if (!updatesExpanded || section) return;
    const panel = document.getElementById(updatesId);
    if (!panel) return;
    let current = true;
    const frame = requestAnimationFrame(() => {
      const animations = panel.getAnimations?.() ?? [];
      void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
        if (current && panel.isConnected) panel.scrollIntoView({ block: 'nearest' });
      });
    });
    return () => { current = false; cancelAnimationFrame(frame); };
  }, [section, updatesExpanded, updatesId]);

  return <main key={section ?? 'main'} className="app-screen computer-screen"
    data-computer-transition={section ? 'push' : returningToOverview ? 'pop' : undefined}>
    <header className={section ? 'top-bar computer-top-bar' : 'top-bar main-top-bar computer-top-bar'}>
      {section ? <button className="nav-icon-button" type="button" aria-label={backLabel} onClick={() => onSection()}><ArrowLeftIcon /></button>
        : <span className="project-symbol"><MonitorIcon /></span>}
      <h1>{section === 'transfer' ? transferTitle : section ? computerSections[section] : '电脑'}</h1>
    </header>
    <div className="computer-scroll computer-sections">
      {restricted && <p className="computer-feedback" role="status">当前设备没有此项权限。请返回电脑页，在连接详情中核对授权。</p>}
      {connected && failed && !restricted && (canControl || canTransfer) && <div className="computer-retry">
        <span role="status">{status ? '电脑状态更新失败，正在显示上次记录。' : '暂时无法读取电脑状态。'}</span>
        <button type="button" className="secondary-button" onClick={retry}>重试</button>
      </div>}
      {!section && <>
        <div className="computer-utility computer-summary">
          <ComputerCardHeading title="连接状态" icon={<GaugeIcon />}>
            <div className="computer-connection-actions">
              <ConnectionStatus phase={phase} detail={detail} onReconnect={onReconnect} compact showReconnect
                onDetails={() => onSection('connection')} />
            </div>
          </ComputerCardHeading>
          <div className="computer-link">
            <div>
              <p className="utility-muted" role="status">{connected ? routeLabel : detail || (phase === 'reconnecting' ? '正在重新连接电脑…'
                : phase === 'offline' ? '电脑连接已断开' : phase === 'error' ? '未能连接电脑' : '正在等待电脑连接')}</p>
              {lastConnectedAt && <p className="utility-muted">最近连通 <time title={new Date(lastConnectedAt).toLocaleString()}>{new Date(lastConnectedAt).toLocaleString('zh-CN', {
                month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
              })}</time></p>}
            </div>
            <ConnectionBeacon key={scope} phase={phase} />
          </div>
        </div>
        {canControl && <DeviceTools config={deviceConfig} status={status} updateStatus={updateStatus} connected={connected}
          checkedAt={checkedAt} live={live} refreshStatus={connected ? retry : undefined} />}
        <h2 className="computer-section-label">{canControl || canTransfer ? '工具与更新' : '版本管理'}</h2>
        <div className="dock-list">
          {(canControl || canTransfer) && <button type="button" className="dock-list-row" onClick={() => onSection('transfer')}>
            <span className="dock-row-icon"><FolderIcon /></span><span className="dock-row-copy"><strong>{transferTitle}</strong>
              {canTransfer && !!transfers?.batch.rows.length && <small>传输队列 · {transfers.batch.rows.filter(t => t.state === 'saved').length}/{transfers.batch.rows.length}</small>}</span><ChevronRightIcon />
          </button>}
          {canControl && <button type="button" className="dock-list-row" onClick={() => onSection('reader')}>
            <span className="dock-row-icon"><MonitorIcon /></span><span className="dock-row-copy"><strong>手机投屏</strong></span><ChevronRightIcon />
          </button>}
          {owner && <button type="button" className="dock-list-row" onClick={() => onSection('experiments')}>
            <span className="dock-row-icon"><ExperimentIcon /></span>
            <span className="dock-row-copy"><strong>实验管理</strong></span>
            <ChevronRightIcon />
          </button>}
          {canControl && <button type="button" className="dock-list-row" onClick={() => onSection('clash')}>
            <span className="dock-row-icon"><ShieldIcon /></span>
            <span className="dock-row-copy"><strong>代理控制</strong><small>Clash Verge · 系统代理与 TUN</small></span>
            <ChevronRightIcon />
          </button>}
          <button type="button" className="dock-list-row computer-updates-toggle" aria-expanded={updatesExpanded}
            aria-controls={updatesId} onClick={onToggleUpdates}>
            <span className="dock-row-icon"><UpdateIcon /></span>
            <span className="dock-row-copy"><strong>版本与更新</strong></span>
            <ChevronDownIcon aria-hidden="true" />
          </button>
          <DisclosurePanel id={updatesId} open={updatesExpanded}>
            <UpdatePanel hostVersion={hostVersion} config={deviceConfig} connected={connected} open={updatesExpanded}
              hostUpdateSupported={status?.hostUpdateSupported} requestedUpdate={requestedUpdate} onUpdateStarted={onUpdateStarted} />
          </DisclosurePanel>
        </div>
      </>}
      {section === 'connection' && <section className="computer-utility computer-connection" aria-label="连接状态">
        <ComputerCardHeading title="连接状态" icon={<GaugeIcon />}>
          <ConnectionStatus phase={phase} detail={detail} onReconnect={onReconnect} compact showReconnect />
        </ComputerCardHeading>
        {detail && !connected && <p className="computer-feedback" role="status">{detail}</p>}
        {!connected && lastConnectedAt && <p className="utility-muted">上次连接 {new Date(lastConnectedAt).toLocaleString()}</p>}
        {deviceAccess && <p className="computer-feedback">
          {deviceAccess.label} · {deviceAccess.permissions.map(permission => permissionLabels[permission]).join(' · ') || '只读'}
        </p>}
        {connected && codexCompatibility && <CodexConnectionDetails key={scope + route}
          config={owner ? deviceConfig : undefined} hostVersion={hostVersion} status={codexCompatibility} />}
        {config.emqxHost && routeStats && onMode && onOptimize &&
          <EmqxDiagnostics key={config.emqxHost} mode={config.routeMode ?? 'smart'} stats={routeStats}
            connected={connected} backup={!!config.backupUrl} onMode={onMode} onOptimize={onOptimize} />}
        {routeLog && routeLog.length > 0 && <RouteTimeline rows={routeLog} />}
        <ConnectionDiagnostics key={`${scope}:${phase}:${route}`} config={deviceConfig} sync={checkSync} endpoint={endpoint}
          routeLabel={routeLabel} phase={phase} onReconnect={onReconnect} />
        <ConnectionSettings onSettings={onSettings} />
      </section>}
      {section === 'experiments' && owner && ((compareReleaseVersions(hostVersion, '2.17.0') ?? 0) < 0
        ? <p className="computer-feedback" role="status">请先将电脑配套服务更新到 2.17.0 或以上版本。</p>
        : <ExperimentPanel key={scope + route} config={deviceConfig} connected={connected} />)}
      {section === 'reader' && canControl && <PhoneReader config={config} deviceConfig={deviceConfig} desktop={status?.reader} supported={status?.supported} />}
      {section === 'clash' && canControl && (status?.clashControl === false
        ? <p className="session-settings-note" role="status">当前电脑未启用代理控制，请检查 Windows 配套服务。</p>
        : <ClashControlsPanel key={scope} config={deviceConfig} connected={connected} />)}
      {section === 'transfer' && (canControl || canTransfer) && <DeviceTools key={'tools-' + scope} transferScope={scope} config={deviceConfig} status={status}
        updateStatus={updateStatus} connected={connected} section="transfer" transferRoute={route} canClipboard={canControl} canShare={canTransfer}
        onUploaded={() => setInboxRevision(value => value + 1)} />}
      {section === 'transfer' && canTransfer && <InboxPanel key={'inbox-' + scope} config={deviceConfig} onUse={onUseInbox}
        scope={scope} route={route} revision={inboxRevision + (transfers?.revision ?? 0)} connected={connected} ticketSupported={(compareReleaseVersions(hostVersion, '1.38.0') ?? -1) >= 0}
        deleteAfterTurn={deleteAttachmentsAfterTurn} onChangeAttachmentCleanup={onChangeAttachmentCleanup} />}
    </div>
  </main>;
}
