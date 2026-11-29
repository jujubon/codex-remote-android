import { useMemo, type ReactNode } from 'react';
import { normalizeLocalUrl, type RemoteConfig } from '../lib/configStore';
import type { CodexCompatibility, ConnectionPhase, DeviceAccess } from '../types/protocol';
import { useDeviceStatus } from '../hooks/useDeviceStatus';
import { ConnectionStatus } from './ConnectionStatus';
import { PhoneReader } from './CrossNetworkReader';
import { DeviceTools } from './DeviceTools';
import { GaugeIcon, MonitorIcon, SettingsIcon } from './Icons';
import type { InboxFile } from '../lib/deviceTools';
import type { StartupUpdate } from '../lib/updates';
import { ConnectionDiagnostics, UpdatePanel } from './ComputerUtilities';
import { InboxPanel } from './InboxPanel';
import { ComputerCardHeading } from './ComputerCardHeading';

const desktopProtocolLabels = { ready: '已连接', offline: '未连接', disabled: '已关闭', incompatible: '协议待适配' } as const;
const permissionLabels = { chat: '聊天', approvals: '审批', files: '文件', control: '电脑控制' } as const;

export function ComputerScreen({ config, connectionUrl, phase, detail, hostVersion, codexCompatibility, deviceAccess, canControl = true, canTransfer = true, requestedUpdate, onUpdateStarted, checkSync, onUseInbox, deleteAttachmentsAfterTurn, onChangeAttachmentCleanup, onReconnect, onSettings, notice }: {
  config: RemoteConfig;
  connectionUrl?: string;
  phase: ConnectionPhase;
  detail: string;
  hostVersion: string;
  codexCompatibility?: CodexCompatibility;
  deviceAccess?: DeviceAccess;
  canControl?: boolean;
  canTransfer?: boolean;
  requestedUpdate?: StartupUpdate;
  onUpdateStarted: () => void;
  checkSync: () => Promise<void>;
  onUseInbox: (file: InboxFile) => void;
  onReconnect: () => void;
  onSettings: () => void;
  deleteAttachmentsAfterTurn?: boolean;
  onChangeAttachmentCleanup: (enabled: boolean) => Promise<void>;
  notice: ReactNode;
}) {
  const active = connectionUrl || config.serverUrl;
  const endpoint = URL.canParse(active) ? new URL(active).host : '';
  const deviceConfig = useMemo(() => active === config.serverUrl ? config : { ...config, serverUrl: active }, [config, active]);
  const connected = phase === 'connected';
  const routeLabel = useMemo(() => {
    const address = active.replace(/^ws(s?):/i, 'http$1:');
    try { if (normalizeLocalUrl(address)) return '局域网直连'; } catch { /* Non-LAN address. */ }
    return /^(http|ws):\/\//i.test(active) ? '直连' : '固定域名';
  }, [active]);
  const { status, updateStatus } = useDeviceStatus(deviceConfig, connected, true);

  return <main className="app-screen computer-screen">
    <header className="top-bar computer-top-bar">
      <span className="project-symbol"><MonitorIcon /></span>
      <h1>电脑</h1>
      <button className="icon-button nav-icon-button" type="button" onClick={onSettings} aria-label="连接设置"><SettingsIcon /></button>
    </header>
    <div className="computer-scroll">
      <section className="computer-utility computer-connection" aria-label="连接状态">
        <ComputerCardHeading title="连接状态" icon={<GaugeIcon />}>
          <ConnectionStatus phase={phase} detail={detail} onReconnect={onReconnect} compact />
        </ComputerCardHeading>
        {detail && !connected && <p className="computer-feedback" role="status">{detail}</p>}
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
            <dt>Codex 桌面通道</dt>
            <dd className="computer-status-pill" data-tone={codexCompatibility.desktopIpc === 'ready' ? 'success'
              : codexCompatibility.desktopIpc === 'incompatible' ? 'error' : undefined}>
              {desktopProtocolLabels[codexCompatibility.desktopIpc]}
            </dd>
            {codexCompatibility.desktopVersion && <small>桌面 {codexCompatibility.desktopVersion}</small>}
            {codexCompatibility.streamVersion !== undefined && <small>IPC {codexCompatibility.streamVersion}</small>}
          </div>
        </dl>}
        <ConnectionDiagnostics key={`${phase}:${active}`} config={deviceConfig} sync={checkSync} endpoint={endpoint} routeLabel={routeLabel} />
      </section>
      {canControl && <PhoneReader config={config} deviceConfig={deviceConfig} desktop={status?.reader} supported={status?.supported} />}
      {canControl && <DeviceTools config={deviceConfig} status={status} updateStatus={updateStatus} connected={connected} />}
      {canTransfer && <InboxPanel key={active} config={deviceConfig} onUse={onUseInbox}
        deleteAfterTurn={deleteAttachmentsAfterTurn} onChangeAttachmentCleanup={onChangeAttachmentCleanup} />}
      <UpdatePanel hostVersion={hostVersion} config={deviceConfig} connected={connected}
        hostUpdateSupported={status?.hostUpdateSupported} requestedUpdate={requestedUpdate} onUpdateStarted={onUpdateStarted} />
    </div>
    {notice && <div className="home-notice">{notice}</div>}
  </main>;
}
