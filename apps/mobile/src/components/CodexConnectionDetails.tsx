import type { CodexCompatibility } from '../types/protocol';
import { useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { connectionReport } from '../lib/connectionReport';
import { saveBackup } from '../lib/saveBackup';
import './codex-connection-details.css';

const desktopProtocolLabels = { ready: '已连接', offline: '未连接', disabled: '已关闭', incompatible: '协议待适配' } as const;
const desktopReadLabels = { native: '正在跟随', standby: '跟随就绪', history: '历史补同步', unavailable: '正在重试' } as const;
const ipcIssues = { missing: '未检测到旧版推送接口', denied: '旧版推送接口访问受限', timeout: '旧版推送握手超时', disconnected: '旧版推送已断开' } as const;

function checkTime(at: number) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '';
  const sameDay = date.toDateString() === new Date().toDateString();
  return date.toLocaleString('zh-CN', {
    ...(!sameDay ? { month: 'numeric', day: 'numeric' } as const : {}),
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

export function CodexConnectionDetails({ status, config, hostVersion }: {
  status: CodexCompatibility; config?: RemoteConfig; hostVersion?: string;
}) {
  const [feedback, setFeedback] = useState('');
  const [pending, setPending] = useState<'check' | 'save'>();
  const busy = useRef(false);
  const { desktopReadMode: mode, desktopIpc, diagnostics } = status;
  const tools = diagnostics?.nativeTools;
  const launcher = diagnostics?.launcher;
  const archive = diagnostics?.archiveCheck;
  const ready = status.appServer === 'ready';
  const shared = diagnostics?.sharedControl;
  const direct = desktopIpc === 'ready';
  async function run(action: 'check' | 'save') {
    if (!config || busy.current) return;
    busy.current = true;
    setPending(action);
    setFeedback('');
    try {
      if (action === 'check') {
        const result = await deviceRequest<{ checked: boolean }>(config, 'compatibility', {});
        setFeedback(result.checked ? '已核对，请查看最新状态。' : '服务未就绪或正在核对，请稍后再试。');
      } else {
        const version = Capacitor.getPlatform() === 'android' ? await CapacitorApp.getInfo().then(i => i.version).catch(() => undefined) : undefined;
        const result = await saveBackup('RoveDock-Connection-' + new Date().toISOString().slice(0, 10) + '.json',
          connectionReport(status, hostVersion, version));
        setFeedback(result === 'requested' ? '已请求下载，请查看浏览器。' : result ? '诊断报告已保存。' : '已取消保存。');
      }
    } catch {
      setFeedback(action === 'save' ? '无法保存，请重新选择位置。' : '未取得检测结果，请稍后重试。');
    } finally { busy.current = false; setPending(undefined); }
  }
  return <div className="codex-connection-details">
    {launcher?.newerDesktop && <p className="computer-feedback" role="status">已检测到新的 Codex 安装。等当前任务结束后正常重开桌面和配套服务，再核对版本。</p>}
    <dl className="computer-check-results" aria-label="Codex 对话状态">
      <div>
        <dt>Codex 对话服务</dt>
        <dd className="computer-status-pill" data-tone={!ready ? 'error' : diagnostics?.loginPending ? undefined : 'success'}>
          {!ready ? '未就绪' : diagnostics?.loginPending ? '等待账号确认' : '已就绪'}
        </dd>
        {diagnostics?.loginPending && <small>手机托管的新任务等待账号确认，已有任务不会因等待而停止。</small>}
      </div>
      <div>
        <dt>桌面对话同步</dt>
        <dd className="computer-status-pill" data-tone={mode === 'standby' || mode === 'native' || direct ? 'success' : undefined}>
          {mode ? desktopReadLabels[mode] : direct ? '实时同步' : '未确认'}
        </dd>
        {mode === 'standby' && <small>打开对话后自动同步进度</small>}
        {mode === 'native' && <small>正在同步桌面对话进度</small>}
      </div>
      {diagnostics && <>
        <div>
          <dt>桌面对话控制</dt>
          <dd className="computer-status-pill" data-tone={direct || shared === 'available' ? 'success' : undefined}>
            {direct ? '桌面直连' : shared === 'available' ? '共享已连接' : shared === 'unavailable' ? '未连接共享' : '未确认'}
          </dd>
          {direct || shared === 'available'
            ? <small>可否引导或停止，请以对话中当前轮次的按钮为准。</small>
            : shared === 'unavailable' && <small>仍可查看已同步的内容。需要控制时，请在任务结束后用共享入口打开 Codex。</small>}
        </div>
        <div>
          <dt>最近归档核对</dt>
          <dd className="computer-status-pill" data-tone={archive?.state === 'ok' ? 'success' : undefined}>
            {!archive ? '待核对' : archive.state === 'ok' ? '已核对' : '等待重试'}
          </dd>
          {archive && <small>{checkTime(archive.at)}{archive.state === 'unavailable' ? ' · 已保留列表，稍后自动重试' : ''}</small>}
        </div>
      </>}
    </dl>
    <details>
      <summary>高级诊断</summary>
      <dl className="computer-check-results">
        {diagnostics && <>
          <div>
            <dt>原生桌面接口</dt>
            <dd>{tools ? '已识别' : '待核实'}</dd>
            <small>{tools ? ['读取', tools.send && '发送', tools.create && '新建', tools.open && '打开'].filter(Boolean).join(' · ')
              : '启动 Codex 后再核对。历史补同步仍可单独工作。'}</small>
          </div>
          <div>
            <dt>引导与停止</dt>
            <dd>{direct || shared === 'available' ? '按轮次核对' : '待核实'}</dd>
            <small>审批只在收到有效请求后显示。断开的共享轮次仅可停止，操作前再次核对。</small>
          </div>
          <div>
            <dt>共享重连</dt>
            <dd>{diagnostics.sharedReconnect === 'supported' ? '支持原服务重连' : diagnostics.sharedReconnect === 'legacy' ? '旧版启动器' : '待核实'}</dd>
            <small>{diagnostics.sharedReconnect === 'legacy' ? '等任务结束后从新版入口正常启动。' : '重连前须在电脑任务中心确认原账号、服务和窗口状态。'}</small>
          </div>
          {launcher && <div>
            <dt>Cockpit 启动入口</dt>
            <dd>{launcher.cli && launcher.shortcut ? '已配置' : '部分待核实'}</dd>
            <small>指定应用{launcher.shortcut ? '已配置' : '待核实'} · 桌面 CLI {launcher.cli ? '已配置' : '待核实'}。检查不会切号。</small>
          </div>}
        </>}
        <div>
          <dt>Codex App Server</dt>
          <dd>{ready ? '已就绪' : '未就绪'}</dd>
          {status.cliVersion && <small>CLI {status.cliVersion}</small>}
          {status.readCheck && <small>{status.readCheck === 'passed' ? '基础只读协议通过'
            : status.readCheck === 'checking' ? '正在检查只读协议' : '基础只读协议检查失败'}</small>}
        </div>
        <div>
          <dt>旧版桌面推送</dt>
          <dd>{desktopProtocolLabels[desktopIpc]}</dd>
          {status.desktopIpcIssue && <small>{ipcIssues[status.desktopIpcIssue]}</small>}
          {status.desktopVersion && <small>桌面 {status.desktopVersion}</small>}
          {status.streamVersion !== undefined && <small>IPC {status.streamVersion}</small>}
        </div>
      </dl>
    </details>
    {config && <div className="control-check">
      {diagnostics?.checkedAt && <small>最近检测 {checkTime(diagnostics.checkedAt)} · 只核对接口，不执行对话操作。</small>}
      <div>
        {(diagnostics?.checkedAt || launcher) && <button type="button" className="secondary-button"
          onClick={() => void run('check')} disabled={!!pending || status.readCheck === 'checking'}>{pending === 'check' ? '检测中…' : '重新检测'}</button>}
        <button type="button" className="secondary-button" disabled={!!pending}
          onClick={() => void run('save')}>{pending === 'save' ? '正在保存…' : '导出脱敏诊断'}</button>
      </div>
      <small>仅保存版本和连接状态，不含账号、路径、地址、对话和日志。</small>
      {feedback && <p role="status">{feedback}</p>}
    </div>}
  </div>;
}
