import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { CenterCommand, NotificationSnapshot } from './notificationCenter';
import type { RemoteConfig } from './configStore';

export interface BackgroundAction {
  threadId?: string;
  action?: string;
  kind?: 'approval' | 'completion' | 'background' | 'mail';
  nonce?: string;
}

interface CodexBackgroundPluginApi {
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  getStatus(): Promise<{ running: boolean; notificationsGranted: boolean; sdkInt: number;
    connection?: 'connected' | 'connecting' | 'retrying' | 'stopped' | 'revoked' }>;
  notificationSettings(): Promise<{ allowed: boolean; modes: Partial<Record<NotificationKind, NotificationMode>> }>;
  openNotificationSettings(options: { kind?: NotificationKind }): Promise<void>;
  start(options: { title?: string; text?: string; threadId?: string; action?: string; serverUrl?: string }): Promise<{ running: boolean }>;
  update(options: { title?: string; text?: string; threadId?: string; action?: string }): Promise<{ running: boolean }>;
  stop(): Promise<{ running: boolean }>;
  clearRemoteData(): Promise<void>;
  threadNotifications(command: CenterCommand & { scope: string }): Promise<NotificationSnapshot & { notify: boolean }>;
  addListener(eventName: 'threadNotificationsChanged', listener: () => void): Promise<PluginListenerHandle>;
  notifyApproval(options: { threadId: string; title?: string; text?: string; action?: string; alertKind?: 'approval' | 'input'; notificationId?: number }): Promise<void>;
  notifyCompletion(options: { threadId: string; title?: string; text?: string; action?: string; notificationId?: number; needsAttention: boolean; completed?: boolean }): Promise<void>;
  cancelNotification(options: { notificationId?: number; kind?: string; threadId?: string }): Promise<void>;
  consumePendingAction(): Promise<{ action: BackgroundAction | null }>;
  addListener(eventName: 'notificationAction', listener: (event: BackgroundAction) => void): Promise<PluginListenerHandle>;
}

export type NotificationKind = 'approval' | 'input' | 'taskProblem' | 'taskResult' | 'todo' | 'mail'
  | 'ordinaryMail' | 'training' | 'background' | 'casting';
export type NotificationMode = 'banner' | 'sound' | 'silent' | 'off';

export const CodexBackground = registerPlugin<CodexBackgroundPluginApi>('CodexBackground');

export async function startBackgroundRuntime(config: RemoteConfig, threadId?: string): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const permission = await CodexBackground.requestNotificationPermission();
    if (!permission.granted) return false;
    await CodexBackground.start({
      title: 'Codex Mobile Remote',
      text: `后台连接已启用 · ${new URL(config.serverUrl).host}`,
      threadId,
      action: threadId ? 'openThread' : 'openBackground',
      serverUrl: config.serverUrl,
    });
    return true;
  } catch {
    return false;
  }
}

export async function resumeBackgroundRuntime(config: RemoteConfig, threadId?: string): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const status = await CodexBackground.getStatus();
    if (status.running && status.connection !== 'stopped' && status.connection !== 'revoked') return true;
    if (status.connection === 'revoked') return false;
  } catch {
    // Fall through to a full permission check and start attempt.
  }
  return startBackgroundRuntime(config, threadId);
}

export async function updateBackgroundThread(threadId?: string, title?: string): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const status = await CodexBackground.getStatus();
    if (!status.running) return false;
    const result = await CodexBackground.update({
      title: 'Codex Mobile Remote',
      text: title ? `后台同步 · ${title}` : '后台连接与审批提醒已启用',
      threadId,
      action: threadId ? 'openThread' : 'openBackground',
    });
    return result.running;
  } catch {
    return false;
  }
}
