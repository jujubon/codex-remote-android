import { useEffect, useId, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { CodexBackground, type NotificationKind, type NotificationMode } from '../lib/background';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ChevronDownIcon, ChevronRightIcon, GaugeIcon } from './Icons';
import { DisclosurePanel } from './DisclosurePanel';
import { NotificationDiagnostics } from './NotificationDiagnostics';
import './notification-settings.css';

const groups: { title: string; rows: [NotificationKind, string, string][] }[] = [
  { title: '助手', rows: [
    ['approval', '审批与队列问题', '命令、文件、权限审批及队列异常'],
    ['input', '等待输入', '助手需要你回复时提醒'],
    ['taskProblem', '任务异常', '执行失败、额度耗尽或压缩失败'],
    ['taskResult', '任务完成与中断', '任务结束或被停止时提醒'],
  ] },
  { title: '提醒', rows: [
    ['todo', '个人待办', '单次和每日定时提醒'],
    ['mail', '重要邮件与邮件待办', '重要来信和待办到期'],
    ['ordinaryMail', '普通邮件', '邮箱设置允许提醒时接收'],
    ['training', '训练组歇', '组间倒计时结束'],
  ] },
  { title: '后台状态', rows: [
    ['background', '电脑连接', '后台连接运行时常驻'],
    ['casting', '跨网投屏', '共享手机屏幕时常驻'],
  ] },
];

const labels: Record<NotificationMode, string> = {
  banner: '可横幅', sound: '有声', silent: '静默', off: '已关闭',
};

export function NotificationSettingsSheet({ paired = false, onClose }: { paired?: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const checksId = useId();
  const [expanded, setExpanded] = useState(false);
  const [settings, setSettings] = useState<Awaited<ReturnType<typeof CodexBackground.notificationSettings>>>();
  const [error, setError] = useState('');
  const [firstRead, setFirstRead] = useState(true);

  useEffect(() => {
    dialog.current?.showModal();
    let mounted = true;
    let refreshId = 0;
    // The permission switch, when present, belongs above all the rows.
    // Never block the settings shortcuts if the system bridge fails to respond.
    const deadline = window.setTimeout(() => setFirstRead(false), 700);
    function refresh() {
      const id = ++refreshId;
      void CodexBackground.notificationSettings().then(value => {
        if (mounted && id === refreshId) { setSettings(value); setError(''); }
      }).catch(() => {
        if (mounted && id === refreshId) setError('暂时无法读取系统通知设置。');
      }).finally(() => {
        if (mounted && id === refreshId) {
          window.clearTimeout(deadline);
          setFirstRead(false);
        }
      });
    }
    refresh();
    const listener = CapacitorApp.addListener('appStateChange', ({ isActive }) => { if (isActive) refresh(); });
    return () => { mounted = false; window.clearTimeout(deadline); void listener.then(handle => handle.remove()).catch(() => undefined); };
  }, []);

  function openSettings(kind?: NotificationKind) {
    setError('');
    void CodexBackground.openNotificationSettings({ kind }).catch(() => setError('无法打开系统通知设置。'));
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId={titleId} title="通知设置" closeLabel="关闭通知设置" onClosed={onClose}
    className="notification-settings-sheet">
    {firstRead ? <p className="utility-muted notification-first-read" role="status">正在读取系统通知设置…</p>
      : <p className="utility-muted">点按下列项目，前往系统设置提醒方式。</p>}
    {settings && !settings.allowed && <button type="button" className="secondary-button" onClick={() => openSettings()}>开启系统通知</button>}
    {error && <p className="computer-feedback" role="alert" data-tone="error">{error}</p>}
    {Capacitor.getPlatform() === 'android' && <div className="notification-checks">
      <button type="button" aria-expanded={expanded} aria-controls={checksId} onClick={() => setExpanded(open => !open)}>
        <GaugeIcon aria-hidden="true" /><span>通知自检</span><ChevronDownIcon aria-hidden="true" />
      </button>
      <DisclosurePanel id={checksId} open={expanded}>
        <NotificationDiagnostics paired={paired} active={expanded} />
      </DisclosurePanel>
    </div>}
    {groups.map(group => <section className="notification-settings-group" key={group.title}>
      <h3>{group.title}</h3>
      <div className="setup-card setup-options">
        {group.rows.map(([kind, title, description]) => {
          const mode = settings?.allowed ? settings.modes[kind] : undefined;
          return <button type="button" className="setup-option notification-settings-row" key={kind} onClick={() => openSettings(kind)}>
            <span className="setup-row-copy"><strong>{title}</strong><small>{description}</small></span>
            {mode && <span className="notification-settings-mode" data-mode={mode}>{labels[mode]}</span>}
            <ChevronRightIcon />
          </button>;
        })}
      </div>
    </section>)}
  </AssistantSettingsSheet>;
}
