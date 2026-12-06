import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { useEffect, useState } from 'react';
import { CodexBackground } from '../lib/background';
import { allowExactTodoReminders, todoReminderStatus } from '../lib/personalTodos';

const testId = -18422;
const testDelay = 20_000;
const channel = 'personal_todos';

export function NotificationDiagnostics({ paired }: { paired: boolean }) {
  const [status, setStatus] = useState<{
    reminder: Awaited<ReturnType<typeof todoReminderStatus>>;
    background: Awaited<ReturnType<typeof CodexBackground.getStatus>>;
    settings: Awaited<ReturnType<typeof CodexBackground.notificationSettings>>;
  }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;
    let current = true;
    let sequence = 0;
    const refresh = async () => {
      const request = ++sequence;
      try {
        const [reminder, background, settings] = await Promise.all([
          todoReminderStatus(), CodexBackground.getStatus(), CodexBackground.notificationSettings(),
        ]);
        if (current && request === sequence) setStatus({ reminder, background, settings });
      } catch {
        if (current && request === sequence) setMessage('暂时无法读取 Android 通知状态。');
      }
    };
    void refresh();
    const listener = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void refresh();
    });
    return () => { current = false; void listener.then(handle => handle.remove()).catch(() => undefined); };
  }, []);

  async function scheduleTest() {
    setBusy(true);
    setMessage('');
    try {
      const reminder = await todoReminderStatus();
      if (!reminder.display) { setMessage('请先开启系统通知。'); return; }
      if (status?.settings.modes.todo === 'off') { setMessage('请先开启个人待办通知渠道。'); return; }
      if (!reminder.exact) { setMessage('请先允许精确定时，再安排锁屏测试。'); return; }
      await LocalNotifications.cancel({ notifications: [{ id: testId }] });
      await LocalNotifications.schedule({ notifications: [{
        id: testId, channelId: channel, title: '随行台 · 锁屏通知测试',
        body: '这是一条本机测试提醒，可以直接清除。',
        schedule: { at: new Date(Date.now() + testDelay), allowWhileIdle: true },
      }] });
      setMessage('测试已安排。现在可以锁屏，约 20 秒后查看系统通知。');
    } catch { setMessage('测试未能安排，请检查系统权限后重试。'); }
    finally { setBusy(false); }
  }

  async function openSettings() {
    if (!status) return;
    try {
      if (status.reminder.display && !status.reminder.exact) await allowExactTodoReminders();
      else if (status.reminder.display) await CodexBackground.openNotificationSettings({ kind: 'todo' });
      else await CodexBackground.openNotificationSettings({});
    } catch { setMessage('无法打开系统通知设置。'); }
  }

  if (Capacitor.getPlatform() !== 'android') return null;
  return <section className="notification-diagnostics" aria-label="通知自检">
    <h3>通知自检</h3>
    {status && <dl className="computer-check-results">
      <div><dt>系统通知</dt><dd>{status.reminder.display ? '已允许' : '未允许'}</dd></div>
      <div><dt>精确定时</dt><dd>{status.reminder.exact ? '已允许' : '未允许'}</dd></div>
      <div><dt>待办横幅</dt><dd>{status.reminder.banner ? '可横幅' : '由系统设置'}</dd></div>
      <div><dt>重要邮件</dt><dd>{!status.reminder.display || status.settings.modes.mail === 'off' ? '已关闭' :
        status.settings.modes.mail === 'banner' ? '可横幅' : '由系统设置'}</dd></div>
      {paired && <div><dt>远程通知服务</dt><dd>{status.background.running ? '运行中' : '未运行'}</dd>
        {!status.background.running && <small>允许随行台在系统后台运行，再回到 App 重连。</small>}</div>}
    </dl>}
    <div className="computer-control-grid">
      <button type="button" className="secondary-button" disabled={!status} onClick={() => void openSettings()}>系统通知设置</button>
      <button type="button" className="primary-button" disabled={!status || busy}
        onClick={() => void scheduleTest()}>{busy ? '正在安排…' : '20 秒锁屏测试'}</button>
    </div>
    {message && <p className="utility-muted" role="status">{message}</p>}
    <p className="utility-muted">测试使用个人待办通知渠道。邮件和助手通知还需要电脑在线及后台连接。</p>
  </section>;
}
