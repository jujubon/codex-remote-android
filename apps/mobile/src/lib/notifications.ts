import { Capacitor } from '@capacitor/core';
import { notificationId, type RecordNotice } from './notificationCenter';
import { CodexBackground } from './background';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { PromptQueueItem, WireApprovalRequest } from '../types/protocol';
import { approvalAttention, approvalKey, attentionAction } from './attention';

const COMPLETION_CHANNEL = 'codex_completions_v4';
const TASK_RESULT_CHANNEL = 'codex_task_results';
const APPROVAL_CHANNEL = 'codex_approvals_v4';
const INPUT_CHANNEL = 'codex_inputs_v1';
const COMPLETION_SOUND = 'codex_completion.wav';
const APPROVAL_SOUND = 'codex_approval.wav';
const INPUT_SOUND = 'codex_input.wav';
let initializationPromise: Promise<boolean> | null = null;

export async function initializeNotifications(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  if (initializationPromise) return initializationPromise;
  initializationPromise = (async () => {
    try {
      let permissions = await LocalNotifications.checkPermissions();
      if (permissions.display === 'prompt' || permissions.display === 'prompt-with-rationale') {
        permissions = await LocalNotifications.requestPermissions();
      }
      if (permissions.display !== 'granted') return false;
      await LocalNotifications.createChannel({
        id: COMPLETION_CHANNEL,
        name: '任务异常',
        description: '执行失败、额度耗尽或上下文压缩失败',
        importance: 5,
        visibility: 1,
        vibration: true,
        sound: COMPLETION_SOUND,
      });
      await LocalNotifications.createChannel({
        id: TASK_RESULT_CHANNEL,
        name: '任务完成与中断',
        description: '正常结束或主动停止的任务',
        importance: 2,
        visibility: 1,
        vibration: false,
      });
      await LocalNotifications.createChannel({
        id: APPROVAL_CHANNEL,
        name: 'Codex 等待审批',
        description: '命令、文件和权限审批通知',
        importance: 5,
        visibility: 1,
        vibration: true,
        sound: APPROVAL_SOUND,
      });
      await LocalNotifications.createChannel({
        id: INPUT_CHANNEL,
        name: 'Codex 等待输入',
        description: '任务等待用户补充输入的通知',
        importance: 5,
        visibility: 1,
        vibration: true,
        sound: INPUT_SOUND,
      });
      return true;
    } catch {
      return false;
    }
  })();
  try {
    return await initializationPromise;
  } finally {
    // Notification permission/channel state can change while the WebView remains alive.
    // Never permanently cache an early denial, startup race or vendor-specific failure.
    initializationPromise = null;
  }
}

export async function notifyTurnFinished(options: {
  threadId: string;
  threadTitle: string;
  status: string;
  durationMs?: number;
  eventId?: string;
}, record?: RecordNotice): Promise<boolean> {
  const status = options.status.toLowerCase();
  const needsAttention = status === 'quota_limited' || status === 'failed';
  const title = status === 'quota_limited' ? 'Codex 额度达到上限'
    : status === 'failed' ? 'Codex 执行失败' : status === 'interrupted' ? 'Codex 已中断' : 'Codex 已完成';
  const duration = options.durationMs != null ? ` · ${formatDuration(options.durationMs)}` : '';
  const id = notificationId(`turn:${options.threadId}:${options.eventId ?? 'latest'}`);
  if (record && !(await record(options.threadId, id, status === 'quota_limited' ? 'quota' : status === 'failed' ? 'failed'
    : status === 'interrupted' ? 'interrupted' : 'completed'))) return true;
  if (!(await initializeNotifications())) return false;
  if (Capacitor.isNativePlatform()) {
    try {
      await CodexBackground.notifyCompletion({
        threadId: options.threadId,
        title,
        text: `${options.threadTitle}${duration}`,
        action: 'openThread',
        notificationId: id,
        needsAttention,
        completed: status === 'completed',
      });
      return true;
    } catch {
      // Fall back to Capacitor LocalNotifications.
    }
  }
  try {
    await LocalNotifications.schedule({
      notifications: [{
        id,
        title,
        body: `${options.threadTitle}${duration}`,
        channelId: needsAttention ? COMPLETION_CHANNEL : TASK_RESULT_CHANNEL,
        ...(needsAttention ? { sound: COMPLETION_SOUND } : {}),
        extra: { type: 'turn', threadId: options.threadId },
      }],
    });
    return true;
  } catch {
    return false;
  }
}

export async function notifyCompactionFailed(options: {
  threadId: string;
  threadTitle: string;
  message: string;
}, record?: RecordNotice): Promise<boolean> {
  if (record && !(await record(options.threadId, notificationId(`compaction:${options.threadId}`), 'compaction'))) return true;
  if (!(await initializeNotifications())) return false;
  const title = 'Codex 上下文压缩失败';
  const body = `${options.threadTitle} · ${options.message}`;
  if (Capacitor.isNativePlatform()) {
    try {
      await CodexBackground.notifyCompletion({
        threadId: options.threadId,
        title,
        text: body,
        action: 'openThread',
        needsAttention: true,
      });
      return true;
    } catch {
      // Fall back to Capacitor LocalNotifications.
    }
  }
  try {
    await LocalNotifications.schedule({
      notifications: [{
        id: notificationId(`compaction:${options.threadId}`),
        title,
        body,
        largeBody: options.message,
        channelId: COMPLETION_CHANNEL,
        sound: COMPLETION_SOUND,
        extra: { type: 'compaction-failed', threadId: options.threadId },
      }],
    });
    return true;
  } catch {
    return false;
  }
}

export async function notifyApprovalRequested(approval: WireApprovalRequest, record?: RecordNotice): Promise<boolean> {
  const title = approval.method === 'antigravity/permission' ? 'Antigravity 等待审批'
    : approval.method === 'item/tool/requestUserInput' ? 'Codex 等你回答' : approval.method.includes('mcpServer/elicitation')
    ? 'Codex 等待 Computer Use 确认'
    : approval.method.includes('fileChange')
      ? 'Codex 等待文件修改确认'
      : approval.method.includes('permissions')
        ? 'Codex 请求额外权限'
        : 'Codex 等待命令确认';
  const body = approval.command || approval.reason || approval.detail || '打开 App 查看详情并确认。';
  const id = notificationId(`approval:${approvalKey(approval.requestId)}`);
  const target = approvalAttention(approval.method, approvalKey(approval.requestId));
  if (record && !(await record(approval.threadId || 'global', id, target.kind === 'input' ? 'input' : 'approval'))) return true;
  if (!(await initializeNotifications())) return false;
  const action = attentionAction(target);
  if (Capacitor.isNativePlatform()) {
    try {
      await CodexBackground.notifyApproval({
        threadId: approval.threadId || 'global',
        title,
        text: body,
        action,
        alertKind: target.kind === 'input' ? 'input' : 'approval',
        notificationId: id,
      });
      return true;
    } catch {
      // Fall back to Capacitor LocalNotifications.
    }
  }
  try {
    await LocalNotifications.schedule({
      notifications: [{
        id,
        title,
        body,
        largeBody: approval.detail || approval.command,
        channelId: target.kind === 'input' ? INPUT_CHANNEL : APPROVAL_CHANNEL,
        sound: target.kind === 'input' ? INPUT_SOUND : APPROVAL_SOUND,
        extra: { action, threadId: approval.threadId },
      }],
    });
    return true;
  } catch {
    return false;
  }
}

export async function notifyThreadAttention(options: {
  threadId: string;
  threadTitle: string;
  kind: 'approval' | 'input';
}, record?: RecordNotice): Promise<boolean> {
  const id = notificationId(`attention:${options.kind}:${options.threadId}`);
  if (record && !(await record(options.threadId, id, options.kind))) return true;
  if (!(await initializeNotifications())) return false;
  const title = options.kind === 'input' ? 'Codex 等待你的输入' : 'Codex 等待审批';
  const body = `${options.threadTitle} · 打开 App 继续处理。`;
  const action = attentionAction({ kind: options.kind });
  if (Capacitor.isNativePlatform()) {
    try {
      await CodexBackground.notifyApproval({
        threadId: options.threadId,
        title,
        text: body,
        action,
        alertKind: options.kind,
        notificationId: id,
      });
      return true;
    } catch {
      // Fall back to Capacitor LocalNotifications.
    }
  }
  try {
    await LocalNotifications.schedule({
      notifications: [{
        id,
        title,
        body,
        channelId: options.kind === 'input' ? INPUT_CHANNEL : APPROVAL_CHANNEL,
        sound: options.kind === 'input' ? INPUT_SOUND : APPROVAL_SOUND,
        extra: { action, threadId: options.threadId },
      }],
    });
    return true;
  } catch {
    return false;
  }
}

export async function notifyQueueProblem(item: PromptQueueItem, threadTitle: string, record?: RecordNotice): Promise<void> {
  const notificationIdValue = notificationId(`queue:${item.id}`);
  if (record && !(await record(item.threadId, notificationIdValue, 'queue'))) return;
  if (!(await initializeNotifications())) return;
  const title = item.status === 'uncertain' ? 'Codex 队列结果待确认' : item.status === 'paused' ? 'Codex 队列已暂停' : 'Codex 队列投递失败';
  const action = attentionAction({ kind: 'queue', id: item.id });
  try {
    await CodexBackground.notifyApproval({ threadId: item.threadId, title, text: threadTitle, action, notificationId: notificationIdValue });
  } catch {
    await LocalNotifications.schedule({ notifications: [{
      id: notificationIdValue, title, body: threadTitle, channelId: APPROVAL_CHANNEL, sound: APPROVAL_SOUND,
      extra: { action, threadId: item.threadId },
    }] }).catch(() => undefined);
  }
}

export function cancelQueueNotification(itemId: string) {
  return cancelNotificationById(notificationId(`queue:${itemId}`));
}

export async function cancelApprovalNotification(requestId: string | number): Promise<void> {
  await cancelNotificationById(notificationId(`approval:${approvalKey(requestId)}`));
}

export async function cancelThreadAttentionNotification(threadId: string, kind: 'approval' | 'input'): Promise<void> {
  await cancelNotificationById(notificationId(`attention:${kind}:${threadId}`));
}

async function cancelNotificationById(id: number): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await CodexBackground.cancelNotification({ notificationId: id });
    return;
  } catch {
    // Continue with the LocalNotifications fallback only when the native path failed.
  }
  try {
    await LocalNotifications.cancel({ notifications: [{ id }] });
    const delivered = await LocalNotifications.getDeliveredNotifications();
    const matching = delivered.notifications.filter((notification) => notification.id === id);
    if (matching.length) await LocalNotifications.removeDeliveredNotifications({ notifications: matching });
  } catch {
    // Notification may already have been dismissed.
  }
}

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.round(durationMs / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
}
