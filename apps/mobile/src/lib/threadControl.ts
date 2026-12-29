import type { RemoteMessage, RemoteThread } from '../types/protocol';

export function sharedControlFor(thread: Pick<RemoteThread, 'sharedTurnId' | 'sharedDetached'> | undefined, turnId?: string | null) {
  if (!turnId || thread?.sharedTurnId !== turnId) return undefined;
  return thread.sharedDetached ? 'stopOnly' : 'shared';
}

type Target = Pick<RemoteThread, 'sharedTurnId' | 'sharedDetached' | 'mobileManaged' | 'mobileRuntimeActive' | 'desktopControlTurnId' | 'assistant'>;

export function turnControls(thread: Target | undefined, turnId: string | undefined, connected: boolean,
  desktopOnly: boolean, desktopIpcReady: boolean | undefined, codexReady: boolean) {
  const none = { canSteer: false, canInterrupt: false };
  if (!connected || !thread || !turnId) return none;
  const shared = sharedControlFor(thread, turnId);
  if (thread.assistant === 'antigravity' || shared === 'stopOnly') return { canSteer: false, canInterrupt: true };
  if (thread.sharedTurnId && !shared) return none;
  const available = shared === 'shared' || (thread.mobileManaged ? thread.mobileRuntimeActive === true && codexReady
    : desktopOnly ? desktopIpcReady === true && (thread.desktopControlTurnId === undefined || thread.desktopControlTurnId === turnId)
    : codexReady);
  return { canSteer: available, canInterrupt: available };
}

export function conversationControl(thread: Target, turnId: string | undefined,
  state: { connected: boolean; running: boolean; readOnly: boolean; loginPending?: boolean;
    canSteer: boolean; canInterrupt: boolean; unavailable?: boolean }) {
  const { connected, running, readOnly, canSteer, canInterrupt } = state;
  const view = (label: string | undefined, tone: 'ok' | 'muted' | 'warning' | 'error', blocked = false, steerOnly = false) =>
    ({ label, tone, blocked, steerOnly });
  if (!connected) return view('未连接 · 仅查看历史', 'muted', true);
  if (readOnly) return view('仅查看对话', 'muted', true);
  if (thread.assistant === 'antigravity') return view(undefined, 'muted');
  const shared = sharedControlFor(thread, turnId);
  if (shared === 'stopOnly') return view(canInterrupt ? '原窗口已断开 · 仅可停止' : '原窗口已断开 · 待核实', 'warning', true);
  if (state.loginPending && running && canSteer && canInterrupt && !shared && turnId && thread.mobileManaged && thread.mobileRuntimeActive)
    return view('核对新账号 · 仅引导、停止本轮', 'warning', true, true);
  if (state.loginPending) return view(canInterrupt ? '核对新账号 · 可停止本轮' : '切换账号 · 等待核实', 'warning', true);
  if (state.unavailable && !canInterrupt && !canSteer) return view('控制连接异常 · 仅查看历史', 'error', true);
  if (!running) return view(undefined, 'muted');
  if (!canInterrupt && !canSteer) return view('本轮仅查看 · 可排队', 'warning');
  const route = shared === 'shared' ? '桌面共享' : thread.mobileManaged ? '手机托管' :
    thread.desktopControlTurnId === turnId && turnId ? '桌面直连' : '桌面运行';
  return view(route + ' · ' + (canSteer && canInterrupt ? '可引导、停止' : canInterrupt ? '可停止' : '可引导'), 'ok');
}

export function deliveryLabel(message: RemoteMessage, executing?: boolean) {
  if (message.role !== 'user' || message.status === 'failed') return;
  if (message.deliveryState === 'uploading') return '上传附件中';
  if (message.deliveryState === 'sending') return '发送中';
  if (message.deliveryState === 'unconfirmed') return '送达待确认';
  if (executing && message.turnId && (message.deliveryAcknowledged || !message.id.startsWith('local_'))) return '执行中';
  return message.deliveryAcknowledged ? '电脑已接收' : undefined;
}
