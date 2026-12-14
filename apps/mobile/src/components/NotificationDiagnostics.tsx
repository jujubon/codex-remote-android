import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { useEffect, useState } from 'react';
import { CodexBackground } from '../lib/background';
import { allowExactTodoReminders, setTodoClockMode, testTodoAlarm, todoReminderStatus } from '../lib/personalTodos';

const connectionLabels = {
  connected: '已连接', connecting: '连接中', retrying: '重连中', stopped: '未连接', revoked: '授权已撤销',
};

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
    const timer = window.setInterval(async () => {
      if (document.hidden) return;
      const request = sequence;
      const background = await CodexBackground.getStatus().catch(() => undefined);
      if (!current || request !== sequence || !background) return;
      setStatus(last => !last || (last.background.running === background.running &&
        last.background.connection === background.connection) ? last : { ...last, background });
    }, 5000);
    return () => {
      current = false;
      window.clearInterval(timer);
      void listener.then(handle => handle.remove()).catch(() => undefined);
    };
  }, []);

  const testAt = status?.reminder.testAt;
  const received = status?.reminder.testReceived;
  useEffect(() => {
    if (!testAt || received) return;
    const timer = window.setTimeout(() => {
      void todoReminderStatus().then(reminder => {
        setStatus(last => last?.reminder.testAt === testAt ? { ...last, reminder } : last);
      }).catch(() => undefined);
    }, Math.max(0, testAt + 2000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [testAt, received]);

  async function scheduleTest() {
    setBusy(true);
    setMessage('');
    try {
      const reminder = await todoReminderStatus();
      if (!reminder.display) { setMessage('请先开启系统通知。'); return; }
      if (status?.settings.modes.todo === 'off') { setMessage('请先开启个人待办通知渠道。'); return; }
      if (!reminder.exact) { setMessage('请先允许精确定时，再安排锁屏测试。'); return; }
      const { testAt } = await testTodoAlarm();
      setStatus(last => last && { ...last, reminder: { ...reminder, testAt, testReceived: 0 } });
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
      <div><dt>后台限制</dt><dd>{status.reminder.restricted ? '系统已限制' : '未检测到'}</dd></div>
      {status.reminder.lastDelay != null && status.reminder.lastDelay >= 0 &&
        <div><dt>上次待办触发延迟</dt><dd>{Math.round(status.reminder.lastDelay / 1000)} 秒</dd></div>}
      <div><dt>系统通知</dt><dd>{status.reminder.display ? '已允许' : '未允许'}</dd></div>
      <div><dt>精确定时</dt><dd>{status.reminder.exact ? '已允许' : '未允许'}</dd></div>
      <div><dt>待办横幅</dt><dd>{!status.reminder.display || status.settings.modes.todo === 'off' ? '已关闭' :
        status.reminder.banner ? '可横幅' : '由系统设置'}</dd></div>
      <div><dt>重要邮件</dt><dd>{!status.reminder.display || status.settings.modes.mail === 'off' ? '已关闭' :
        status.settings.modes.mail === 'banner' ? '可横幅' : '由系统设置'}</dd></div>
      {(paired || status.background.running) && <div><dt>后台通知连接</dt>
        <dd role="status">{!status.background.running ? '服务未运行' :
          status.background.connection ? connectionLabels[status.background.connection] : '状态未知'}</dd>
        {!status.background.running ? <small>允许随行台在系统后台运行，再回到 App 重连。</small> :
          status.background.connection === 'revoked' ? <small>这台手机的授权已撤销，请重新配对。</small> :
          status.background.connection !== 'connected' &&
            <small>邮件和助手提醒可能延迟。请检查手机网络和电脑服务。本机待办可独立提醒。</small>}
      </div>}
    </dl>}
    {status && <div className="utility-muted">
      <button type="button" className="dock-link" disabled={busy} onClick={async () => {
        if (!status.reminder.clockMode && !status.reminder.exact) { await openSettings(); return; }
        setBusy(true);
        try {
          const reminder = await setTodoClockMode(!status.reminder.clockMode);
          setStatus(last => last && { ...last, reminder });
          setMessage('已重新安排待办提醒，请锁屏测试。');
        } catch { setMessage('无法切换，请检查精确定时权限。'); }
        finally { setBusy(false); }
      }}>{status.reminder.clockMode ? '关闭待办闹钟模式' : '开启待办闹钟模式'}</button>
      <p>锁屏后经常延迟时可开启。系统可能显示下次闹钟时间，仍按待办通知渠道提醒。</p>
      {status.reminder.restricted && <p>请在手机应用管理中允许随行台后台运行。荣耀手机还需检查应用启动管理中的自启动和后台活动。</p>}
    </div>}
    <div className="computer-control-grid">
      <button type="button" className="secondary-button" disabled={!status} onClick={() => void openSettings()}>系统通知设置</button>
      <button type="button" className="primary-button" disabled={!status || busy}
        onClick={() => void scheduleTest()}>{busy ? '正在安排…' : '20 秒锁屏测试'}</button>
    </div>
    {message && <p className="utility-muted" role="status">{message}</p>}
    {!!testAt && <p className="utility-muted" role="status">{received ?
      `上次测试的系统闹钟已触发，距计划时间约 ${Math.max(0, Math.round((received - testAt) / 1000))} 秒。未看到横幅时，请检查通知渠道和勿扰模式。` :
      Date.now() < testAt ? '测试已安排。现在可以锁屏，约 20 秒后查看系统通知。' :
        '暂未收到测试闹钟回执，请稍后返回此页查看，并检查系统省电设置。'}</p>}
    <p className="utility-muted">测试使用个人待办通知渠道。邮件和助手通知还需要电脑在线及后台连接。</p>
  </section>;
}
