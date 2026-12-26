import type { CodexCompatibility } from '../types/protocol';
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

export function CodexConnectionDetails({ status }: { status: CodexCompatibility }) {
  const { desktopReadMode: mode, desktopIpc, diagnostics } = status;
  const archive = diagnostics?.archiveCheck;
  const ready = status.appServer === 'ready';
  const shared = diagnostics?.sharedControl;
  const direct = desktopIpc === 'ready';
  return <div className="codex-connection-details">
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
  </div>;
}
