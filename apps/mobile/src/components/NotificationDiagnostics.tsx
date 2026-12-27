import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { useEffect, useState } from 'react';
import { CodexBackground } from '../lib/background';
import { allowExactTodoReminders, setTodoClockMode, testTodoAlarm, todoReminderStatus } from '../lib/personalTodos';

const connectionLabels = {
  connected: '已连接', connecting: '连接中', retrying: '重连中', stopped: '未连接', revoked: '授权已撤销',
};

export function NotificationDiagnostics({ paired, active }: { paired: boolean; active: boolean }) {
  const [status, setStatus] = useState<{
    reminder: Awaited<ReturnType<typeof todoReminderStatus>>;
    settings: Awaited<ReturnType<typeof CodexBackground.notificationSettings>>;
  }>();
  const [background, setBackground] = useState<Awaited<ReturnType<typeof CodexBackground.getStatus>>>();
  const [failed, setFailed] = useState(false);
  const [revision, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!active || Capacitor.getPlatform() !== 'android') return;
    let current = true;
    let sequence = 0;
    const refresh = async () => {
      const request = ++sequence;
      setFailed(false);
      const [reminder, connection, settings] = await Promise.allSettled([
        todoReminderStatus(), CodexBackground.getStatus(), CodexBackground.notificationSettings(),
      ]);
      if (!current || request !== sequence) return;
      setBackground(connection.status === 'fulfilled' ? connection.value : undefined);
      if (reminder.status === 'fulfilled' && settings.status === 'fulfilled') {
        setStatus({ reminder: reminder.value, settings: settings.value });
      } else {
        setStatus(undefined);
        setFailed(true);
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
      if (current && request === sequence) setBackground(background);
    }, 5000);
    return () => {
      current = false;
      window.clearInterval(timer);
      void listener.then(handle => handle.remove()).catch(() => undefined);
    };
  }, [active, revision]);

  const testAt = status?.reminder.testAt;
  const received = status?.reminder.testReceived;
  useEffect(() => {
    if (!active || !testAt || received) return;
    const timer = window.setTimeout(() => {
      void todoReminderStatus().then(reminder => {
        setStatus(last => last?.reminder.testAt === testAt ? { ...last, reminder } : last);
      }).catch(() => undefined);
    }, Math.max(0, testAt + 2000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [active, testAt, received]);

  async function scheduleTest() {
    setBusy(true);
    setMessage('');
    try {
      const reminder = await todoReminderStatus();
      if (!reminder.display) { setMessage('请先开启系统通知。'); return; }
      if (status?.settings.modes.todo === 'off') { setMessage('请先开启个人待办通知渠道。'); return; }
      if (!reminder.exact) { setMessage('请先允许精确定时，再试发提醒。'); return; }
      const { testAt } = await testTodoAlarm();
      setStatus(last => last && { ...last, reminder: { ...reminder, testAt, testReceived: 0 } });
    } catch { setMessage('未能安排试发提醒，请检查系统权限后重试。'); }
    finally { setBusy(false); }
  }

  async function openSettings() {
    try {
      if (status?.reminder.display && !status.reminder.exact) await allowExactTodoReminders();
      else if (status?.reminder.display) await CodexBackground.openNotificationSettings({ kind: 'todo' });
      else await CodexBackground.openNotificationSettings({});
    } catch { setMessage('无法打开系统通知设置。'); }
  }

  if (Capacitor.getPlatform() !== 'android') return null;
  return <section className="notification-diagnostics" aria-label="通知自检">
    {(failed || !background) && <div className="computer-retry">
      <span role="status">{failed ? '通知设置未能读取' : '正在等待后台服务回执'}</span>
      <button type="button" className="dock-link" onClick={() => retry(n => n + 1)}>重新检测</button>
    </div>}
    <dl className="computer-check-results">
      {status && <>
      <div><dt>后台限制</dt><dd>{status.reminder.restricted ? '系统已限制' : '未检测到'}</dd></div>
      {status.reminder.lastDelay != null && status.reminder.lastDelay >= 0 &&
        <div><dt>上次待办触发延迟</dt><dd>{Math.round(status.reminder.lastDelay / 1000)} 秒</dd></div>}
      <div><dt>系统通知</dt><dd>{status.reminder.display ? '已允许' : '未允许'}</dd></div>
      <div><dt>精确定时</dt><dd>{status.reminder.exact ? '已允许' : '未允许'}</dd></div>
      <div><dt>待办横幅</dt><dd>{!status.reminder.display || status.settings.modes.todo === 'off' ? '已关闭' :
        status.reminder.banner ? '可横幅' : '由系统设置'}</dd></div>
      <div><dt>重要邮件</dt><dd>{!status.reminder.display || status.settings.modes.mail === 'off' ? '已关闭' :
        status.settings.modes.mail === 'banner' ? '可横幅' : '由系统设置'}</dd></div>
      </>}
      {background && (paired || background.running) && <div><dt>后台通知连接</dt>
        <dd role="status">{!background.running ? '服务未运行' :
          background.connection ? connectionLabels[background.connection] : '状态未知'}</dd>
        {!background.running ? <small>允许随行台在系统后台运行，再回到 App 重连。</small> :
          background.connection === 'revoked' ? <small>这台手机的授权已撤销，请重新配对。</small> :
          background.connection !== 'connected' &&
            <small>邮件和助手提醒可能延迟。请检查手机网络和电脑服务。本机待办可独立提醒。</small>}
      </div>}
    </dl>
    {status && <div className="utility-muted">
      <button type="button" className="dock-link" disabled={busy} onClick={async () => {
        if (!status.reminder.clockMode && !status.reminder.exact) { await openSettings(); return; }
        setBusy(true);
        try {
          const reminder = await setTodoClockMode(!status.reminder.clockMode);
          setStatus(last => last && { ...last, reminder });
          setMessage('已重新安排待办提醒。可试发一条提醒，锁屏检查能否收到。');
        } catch { setMessage('无法切换，请检查精确定时权限。'); }
        finally { setBusy(false); }
      }}>{status.reminder.clockMode ? '关闭待办闹钟模式' : '开启待办闹钟模式'}</button>
      <p>锁屏后经常延迟时可开启。系统可能显示下次闹钟时间，仍按待办通知渠道提醒。</p>
      {status.reminder.restricted && <p>请在手机应用管理中允许随行台后台运行。荣耀手机还需检查应用启动管理中的自启动和后台活动。</p>}
    </div>}
    <p className="utility-muted">试发后可锁屏，约 20 秒后会收到一条本机待办提醒。邮件和助手通知还需要电脑在线及后台连接。</p>
    <div className="notification-test-actions">
      <button type="button" className="dock-link" onClick={() => void openSettings()}>
        {status?.reminder.display && !status.reminder.exact ? '允许精确定时' : '系统通知设置'}
      </button>
      <button type="button" className="secondary-button" disabled={!status || busy}
        onClick={() => void scheduleTest()}>{busy ? '正在安排…' : '试发待办提醒'}</button>
    </div>
    {message && <p className="utility-muted" role="status">{message}</p>}
    {!!testAt && <p className="utility-muted" role="status">{received ?
      `上次试发的闹钟已触发，距计划时间约 ${Math.max(0, Math.round((received - testAt) / 1000))} 秒。未看到横幅时，请检查通知渠道和勿扰模式。` :
      Date.now() < testAt ? '试发提醒已安排，现在可以锁屏。' :
        '暂未收到试发提醒的回执，请稍后返回此页查看，并检查系统省电设置。'}</p>}
  </section>;
}
