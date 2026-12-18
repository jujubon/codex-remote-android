import { useEffect, useId, useMemo } from 'react';
import { normalizeLocalUrl, type RemoteConfig } from '../lib/configStore';
import type { CodexCompatibility, ConnectionPhase, DeviceAccess } from '../types/protocol';
import { useDeviceStatus } from '../hooks/useDeviceStatus';
import { ConnectionStatus } from './ConnectionStatus';
import { PhoneReader } from './CrossNetworkReader';
import { DeviceTools } from './DeviceTools';
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, FolderIcon, GaugeIcon, MonitorIcon, ShieldIcon, UpdateIcon } from './Icons';
import type { InboxFile } from '../lib/deviceTools';
import type { StartupUpdate } from '../lib/updates';
import { ConnectionDiagnostics, UpdatePanel } from './ComputerUtilities';
import { DisclosurePanel } from './DisclosurePanel';
import { InboxPanel } from './InboxPanel';
import { ComputerCardHeading } from './ComputerCardHeading';
import { ClashControlsPanel } from './ClashControlsPanel';
import { EmqxDiagnostics } from './EmqxDiagnostics';
import type { Mode, RouteStats } from '../lib/routePolicy';
import { NotificationDiagnostics } from './NotificationDiagnostics';

const desktopProtocolLabels = { ready: '已连接', offline: '未连接', disabled: '已关闭', incompatible: '协议待适配' } as const;
const desktopReadLabels = { native: '正在跟随', standby: '跟随就绪', history: '历史补同步', unavailable: '正在重试' } as const;
const ipcIssues = { missing: '未检测到旧版推送接口', denied: '旧版推送接口访问受限', timeout: '旧版推送握手超时', disconnected: '旧版推送已断开' } as const;
const permissionLabels = { chat: '聊天', approvals: '审批', files: '文件', control: '电脑控制' } as const;
export type ComputerSection = 'transfer' | 'reader' | 'connection' | 'clash';
const computerSections = { transfer: '文件与剪贴板', reader: '手机投屏', connection: '连接详情', clash: '代理控制' };

export function ComputerScreen({ config, connectionUrl, usingEmqx, lastConnectedAt, phase, detail, codexCompatibility, deviceAccess, canControl = true, canTransfer = true,
  section, onSection, backLabel, returningToOverview, checkSync, onUseInbox, deleteAttachmentsAfterTurn, onChangeAttachmentCleanup, routeStats, onMode, onOptimize,
  onReconnect, onSettings, hostVersion, updatesExpanded, onToggleUpdates, requestedUpdate, onUpdateStarted }: {
  config: RemoteConfig;
  connectionUrl?: string;
  usingEmqx?: boolean;
  routeStats?: RouteStats;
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
  onUseInbox: (file: InboxFile) => void;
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
  const routeLabel = useMemo(() => {
    if (usingEmqx) return 'EMQX 备用通道';
    if (active === config.backupUrl) return '备用远程连接';
    const address = active.replace(/^ws(s?):/i, 'http$1:');
    try { if (normalizeLocalUrl(address)) return '局域网直连'; } catch { /* Non-LAN address. */ }
    return /^(http|ws):\/\//i.test(active) ? '直连' : '固定域名';
  }, [active, config.backupUrl, usingEmqx]);
  const { status, updateStatus } = useDeviceStatus(deviceConfig, connected, section === 'reader');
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
      <h1>{section ? computerSections[section] : '电脑'}</h1>
    </header>
    <div className="computer-scroll">
      {!section && <>
        <div className="computer-utility computer-summary">
          <ComputerCardHeading title="连接状态" icon={<MonitorIcon />}>
            <div className="computer-connection-actions">
              <ConnectionStatus phase={phase} detail={detail} onReconnect={onReconnect} compact showReconnect />
              <button type="button" className="dock-link" aria-label="连接详情" onClick={() => onSection('connection')}>
                详情<ChevronRightIcon />
              </button>
            </div>
          </ComputerCardHeading>
          <p className="utility-muted" role="status">{connected ? routeLabel : (detail || '正在等待电脑连接')}</p>
          {lastConnectedAt && <p className="utility-muted">最近连通 {new Date(lastConnectedAt).toLocaleString()}</p>}
        </div>
        {canControl && <DeviceTools config={deviceConfig} status={status} updateStatus={updateStatus} connected={connected} />}
        <div className="dock-list">
          {(canControl || canTransfer) && <button type="button" className="dock-list-row" onClick={() => onSection('transfer')}>
            <span className="dock-row-icon"><FolderIcon /></span><span className="dock-row-copy"><strong>文件与剪贴板</strong>
              <small>{canControl && canTransfer ? '发送文件、收件箱与剪贴板' : canTransfer ? '发送文件与手机收件箱' : '互传剪贴板文字'}</small></span><ChevronRightIcon />
          </button>}
          {canControl && <button type="button" className="dock-list-row" onClick={() => onSection('reader')}>
            <span className="dock-row-icon"><MonitorIcon /></span><span className="dock-row-copy"><strong>手机投屏</strong><small>同一 Wi-Fi 与跨网投屏</small></span><ChevronRightIcon />
          </button>}
          {canControl && <button type="button" className="dock-list-row" onClick={() => onSection('clash')}>
            <span className="dock-row-icon"><ShieldIcon /></span>
            <span className="dock-row-copy"><strong>代理控制</strong><small>Clash Verge、系统代理和 TUN</small></span>
            <ChevronRightIcon />
          </button>}
          <button type="button" className="dock-list-row computer-updates-toggle" aria-expanded={updatesExpanded}
            aria-controls={updatesId} onClick={onToggleUpdates}>
            <span className="dock-row-icon"><UpdateIcon /></span>
            <span className="dock-row-copy"><strong>版本与更新</strong><small>检查手机和电脑版本</small></span>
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
        {connected && codexCompatibility && <dl className="computer-check-results" aria-label="Codex 通道">
          <div>
            <dt>Codex App Server</dt>
            <dd className="computer-status-pill" data-tone={codexCompatibility.appServer === 'ready' ? 'success' : 'error'}>
              {codexCompatibility.appServer === 'ready' ? '已就绪' : '未就绪'}
            </dd>
            {codexCompatibility.cliVersion && <small>CLI {codexCompatibility.cliVersion}</small>}
            {codexCompatibility.readCheck && <small>{codexCompatibility.readCheck === 'passed' ? '基础只读协议通过'
              : codexCompatibility.readCheck === 'checking' ? '正在检查只读协议' : '基础只读协议检查失败'}</small>}
          </div>
          <div>
            <dt>Codex 桌面同步</dt>
            <dd className="computer-status-pill" data-tone={codexCompatibility.desktopReadMode === 'native' || codexCompatibility.desktopReadMode === 'standby' ? 'success'
              : codexCompatibility.desktopReadMode ? undefined : codexCompatibility.desktopIpc === 'ready' ? 'success'
              : codexCompatibility.desktopIpc === 'incompatible' ? 'error' : undefined}>
              {codexCompatibility.desktopReadMode ? desktopReadLabels[codexCompatibility.desktopReadMode]
                : desktopProtocolLabels[codexCompatibility.desktopIpc]}
            </dd>
            {codexCompatibility.desktopReadMode === 'standby' && <small>打开对话后自动同步进度</small>}
            {codexCompatibility.desktopReadMode === 'native' && <small>正在同步桌面对话进度</small>}
            {codexCompatibility.desktopIpcIssue
              ? <small>{ipcIssues[codexCompatibility.desktopIpcIssue]}</small>
              : codexCompatibility.desktopReadMode && <small>旧版推送{desktopProtocolLabels[codexCompatibility.desktopIpc]}</small>}
            {codexCompatibility.desktopVersion && <small>桌面 {codexCompatibility.desktopVersion}</small>}
            {codexCompatibility.streamVersion !== undefined && <small>IPC {codexCompatibility.streamVersion}</small>}
          </div>
        </dl>}
        {config.emqxHost && routeStats && onMode && onOptimize &&
          <EmqxDiagnostics key={config.emqxHost} mode={config.routeMode ?? 'smart'} stats={routeStats}
            connected={connected} backup={!!config.backupUrl} onMode={onMode} onOptimize={onOptimize} />}
        <ConnectionDiagnostics key={`${phase}:${active}`} config={deviceConfig} sync={checkSync} endpoint={endpoint}
          routeLabel={routeLabel} phase={phase} onReconnect={onReconnect} />
        <button type="button" className="secondary-button" onClick={onSettings}>连接设置</button>
      </section>}
      {section === 'connection' && <div className="computer-utility notification-diagnostics-card"><NotificationDiagnostics paired /></div>}
      {section === 'reader' && canControl && <PhoneReader config={config} deviceConfig={deviceConfig} desktop={status?.reader} supported={status?.supported} />}
      {section === 'clash' && canControl && (status?.clashControl === false
        ? <p className="session-settings-note" role="status">当前电脑未启用代理控制，请检查 Windows 配套服务。</p>
        : <ClashControlsPanel config={deviceConfig} connected={connected} />)}
      {section === 'transfer' && (canControl || canTransfer) && <DeviceTools config={deviceConfig} status={status}
        updateStatus={updateStatus} connected={connected} section="transfer" canClipboard={canControl} canShare={canTransfer} />}
      {section === 'transfer' && canTransfer && <InboxPanel key={active} config={deviceConfig} onUse={onUseInbox}
        deleteAfterTurn={deleteAttachmentsAfterTurn} onChangeAttachmentCleanup={onChangeAttachmentCleanup} />}
    </div>
  </main>;
}
