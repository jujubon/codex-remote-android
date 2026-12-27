import type { ConnectionPhase } from '../types/protocol';
import { REVOKED_CONNECTION } from '../lib/RemoteSocket';
import { ChevronRightIcon } from './Icons';

const LABELS: Record<ConnectionPhase, string> = {
  idle: '未配置',
  connecting: '连接中',
  connected: '已连接',
  reconnecting: '重连中',
  offline: '离线',
  error: '连接异常',
};

export function ConnectionStatus({ phase, detail, onReconnect, onDetails, compact = false, showReconnect = false }: {
  phase: ConnectionPhase; detail?: string; onReconnect: () => void; compact?: boolean; showReconnect?: boolean;
  onDetails?: () => void;
}) {
  const canReconnect = detail !== REVOKED_CONNECTION && (phase === 'error' || phase === 'offline' || phase === 'reconnecting');
  const className = `connection-status connection-${phase}`;
  const label = detail ? `${LABELS[phase]}：${detail}` : LABELS[phase];
  const content = <>
      <span className="status-dot" />
      <span className="status-copy">
        <span>{showReconnect && canReconnect ? '重新连接' : LABELS[phase]}</span>
        {!compact && detail ? <small>{detail}</small> : null}
      </span>
  </>;
  const details = onDetails && <button type="button" className={canReconnect ? 'connection-details' : className + ' connection-details'}
    aria-label={canReconnect ? '连接详情' : `${label}，查看连接详情`} onClick={onDetails}>
    {!canReconnect && content}<ChevronRightIcon />
  </button>;
  if (canReconnect) return <>
    <button className={className} type="button" data-explicit-reconnect={showReconnect || undefined}
      title={detail || LABELS[phase]} aria-label={showReconnect ? '重新连接' : `${label}，点击重连`}
      onClick={onReconnect}>{content}</button>
    {details}
  </>;
  return details ?? <span className={className} role="status" aria-label={label} title={detail || LABELS[phase]}>{content}</span>;
}
