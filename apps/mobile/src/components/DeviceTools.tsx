import { AssistantSelect } from './AssistantSelect';
import { ConfirmationDialog } from './ConfirmationDialog';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { afterDialogClose } from '../lib/dialogMotion';
import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import type { RemoteConfig } from '../lib/configStore';
import type { ConnectionPhase } from '../types/protocol';
import { useDeviceStatus } from '../hooks/useDeviceStatus';
import { deviceRequest, QUICK_SHARE_KEY, readPhoneClipboard, writePhoneClipboard, type DeviceStatus, type HoldDuration } from '../lib/deviceTools';
import { UploadFiles } from './FileBatch';
import { cacheScope } from '../lib/remoteCache';
import { ChevronDownIcon, ClipboardIcon, CloseIcon, MonitorOffIcon, PowerIcon, SettingsIcon, ShieldIcon, UpdateIcon, UploadIcon, VolumeOffIcon } from './Icons';
import { ComputerCardHeading } from './ComputerCardHeading';
import { SheetGrip } from './SheetGrip';

import { useLocalClips } from './SessionTools';

type DeviceTool = 'clipboard' | 'screen' | 'share' | 'display' | 'mute';

export function DeviceTools({ config, status, updateStatus, checkedAt, live, refreshStatus, runningThreadId, connected, section = 'controls', canClipboard = true, canShare = true, onUploaded, transferScope, transferRoute }: {
  config: RemoteConfig;
  status?: DeviceStatus;
  checkedAt?: number;
  live?: boolean;
  refreshStatus?: () => void;
  updateStatus: (status: DeviceStatus) => void;
  runningThreadId?: string;
  connected: boolean;
  section?: 'controls' | 'transfer';
  transferScope?: string;
  transferRoute?: string;
  canClipboard?: boolean;
  canShare?: boolean;
  onUploaded?: () => void;
}) {
  const [activeTool, setActiveTool] = useState<DeviceTool>();
  const [minutes, setMinutes] = useState<HoldDuration>(runningThreadId ? 'task' : 60);
  const [quickShare, setQuickShare] = useState(false);
  const [savingQuickShare, setSavingQuickShare] = useState(false);
  const clips = useLocalClips(cacheScope(config.serverUrl, config.pairingToken));
  const [receiveSettingsOpen, setReceiveSettingsOpen] = useState(false);
  const receiveSettingsId = useId();
  const [feedback, setFeedback] = useState<{ tool: DeviceTool; text: string; error?: boolean }>();
  const [muted, setMuted] = useState<boolean>();
  const [displayOff, setDisplayOff] = useState<boolean>();
  const [confirmShutdown, setConfirmShutdown] = useState(false);
  const computerControls = !runningThreadId && status?.computerControls === true;
  const displayControl = computerControls && status?.displayControl === true;

  useEffect(() => {
    if (section !== 'transfer' || !canShare || runningThreadId || !Capacitor.isNativePlatform()) return;
    void Preferences.get({ key: QUICK_SHARE_KEY }).then(({ value }) => setQuickShare(value === '1'))
      .catch(error => setFeedback({ tool: 'share', text: message(error), error: true }));
  }, [canShare, runningThreadId, section]);

  useEffect(() => { setMuted(undefined); setDisplayOff(undefined); }, [config, connected]);
  useEffect(() => {
    if (section !== 'controls' || !computerControls || !connected || activeTool === 'screen' || activeTool === 'display' || activeTool === 'mute') return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refreshControls() {
      if (!document.hidden) {
        await Promise.all([
          deviceRequest<{ muted: boolean }>(config, 'audio/mute').then(audio => {
            if (current) setMuted(audio.muted);
          }, () => { if (current) setMuted(undefined); }),
          displayControl && deviceRequest<{ displayOff: boolean }>(config, 'display/power').then(display => {
            if (current) setDisplayOff(display.displayOff);
          }, () => { if (current) setDisplayOff(undefined); }),
        ]);
      }
      if (current) timer = setTimeout(() => void refreshControls(), 5000);
    }
    void refreshControls();
    return () => { current = false; clearTimeout(timer); };
  }, [computerControls, displayControl, connected, config, activeTool, section]);

  const disabled = Boolean(activeTool) || status?.supported === false;

  async function run(tool: DeviceTool, operation: () => Promise<string | void>) {
    if (disabled) return;
    setActiveTool(tool);
    setFeedback(undefined);
    try {
      const text = await operation();
      if (text) setFeedback({ tool, text });
    }
    catch (error) { setFeedback({ tool, text: message(error), error: true }); }
    finally { setActiveTool(undefined); }
  }

  function feedbackFor(tool: DeviceTool) {
    return activeTool === tool ? <p className="computer-feedback computer-reveal" role="status">正在等待电脑响应…</p> :
      feedback?.tool === tool ? <p className="computer-feedback computer-reveal" data-tone={feedback.error ? 'error' : 'success'}
        role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p> : null;
  }

  const outdated = !connected || live === false;
  const controlsDisabled = disabled || !connected || (section === 'controls' && !!status && outdated);
  const lockButton = <button type="button" className="computer-control-button" disabled={controlsDisabled || status?.supported !== true}
    onClick={() => void run('screen', async () => {
      await deviceRequest(config, 'power/lock');
      return 'Windows 已接收锁屏请求。';
    })}><ShieldIcon /><span>锁定电脑</span></button>;
  const muteSwitch = <ComputerControlSwitch label="电脑静音" icon={<VolumeOffIcon />} checked={connected ? muted : undefined}
    disabled={controlsDisabled || !computerControls}
    pending={activeTool === 'mute'} error={feedback?.tool === 'mute' ? feedback.text : undefined}
    onToggle={() => void run('mute', async () => {
      const audio = await deviceRequest<{ muted: boolean }>(config, 'audio/mute', { muted: !muted });
      setMuted(audio.muted);
    })} />;
  const shutdownButton = <button type="button" className="computer-control-button computer-shutdown-button"
    disabled={controlsDisabled || !computerControls || status?.shutdownPending} aria-haspopup="dialog"
    onClick={() => setConfirmShutdown(true)}>
    <PowerIcon /><span>{status?.shutdownPending ? '已请求关机' : '关闭电脑'}</span>
  </button>;
  const releaseHold = () => void run('screen', async () => {
    updateStatus(await deviceRequest<DeviceStatus>(config, 'power/release'));
    return '已取消保持唤醒，电脑恢复原休眠策略。';
  });

  return <div className="device-tools">
      {status?.supported === false && <p role="status">此电脑未提供 Windows 设备工具。</p>}
      {section === 'transfer' && canClipboard && <section className="computer-utility" aria-busy={activeTool === 'clipboard'}>
        <ComputerCardHeading title="剪贴板" icon={<ClipboardIcon />} />
        <div className="device-actions clipboard-actions">
          <button type="button" className="secondary-button" disabled={disabled} onClick={() => void run('clipboard', async () => {
            const text = await readPhoneClipboard();
            if (!text) return '手机剪贴板没有可发送的文本。';
            await deviceRequest(config, 'clipboard/write', { text });
            clips.capture(text);
            return '已复制到电脑剪贴板。';
          })}>发送手机剪贴板</button>
          <button type="button" className="secondary-button" disabled={disabled} onClick={() => void run('clipboard', async () => {
            const { text } = await deviceRequest<{ text: string }>(config, 'clipboard/read');
            if (!text) return '电脑剪贴板没有可拉取的文本。';
            await writePhoneClipboard(text);
            clips.capture(text);
            return '已复制到手机剪贴板。';
          })}>拉取电脑剪贴板</button>
        </div>
        {feedbackFor('clipboard')}
        {clips.panel}
      </section>}
      {section === 'controls' && <section className={runningThreadId ? undefined : 'computer-utility'} aria-busy={activeTool === 'screen'}>
        {!runningThreadId && <ComputerCardHeading title="电脑控制" icon={<SettingsIcon />}>
          {status?.awakeUntil && !outdated && <span className="computer-status-pill" data-tone="success">挂机中</span>}
          {checkedAt !== undefined && <div className="device-freshness">
            <small>{checkedAt ? (outdated ? '上次读取 ' : '更新于 ') + new Date(checkedAt).toLocaleTimeString('zh-CN')
              : connected ? '正在读取设备状态' : '离线 · 状态未知'}</small>
            {refreshStatus && <button type="button" className="nav-icon-button" aria-label="刷新状态" onClick={refreshStatus}>
              <UpdateIcon aria-hidden="true" />
            </button>}
          </div>}
        </ComputerCardHeading>}
        {!runningThreadId ? <div className="computer-control-grid">
          <div className="computer-control-row" role="group" aria-label="屏幕与声音">
            <ComputerControlSwitch label="熄屏挂机" icon={<MonitorOffIcon />} checked={connected ? displayOff : undefined}
              disabled={controlsDisabled || !displayControl}
              pending={activeTool === 'display'} error={feedback?.tool === 'display' ? feedback.text : undefined}
              onToggle={() => void run('display', async () => {
                const display = await deviceRequest<{ displayOff: boolean }>(config, 'display/power', { displayOff: !displayOff });
                setDisplayOff(display.displayOff);
              })} />
            {muteSwitch}
          </div>
          <div className="computer-control-row" role="group" aria-label="电脑操作">
            {lockButton}
            {shutdownButton}
          </div>
        </div> : <div className="device-actions">
          <label className="device-duration computer-setting-row">保持唤醒
            <AssistantSelect aria-label="保持唤醒时长" value={minutes} onValueChange={value => setMinutes(value === 'task' ? 'task' : Number(value) as HoldDuration)}>
              <option value={30}>30 分钟</option>
              <option value={60}>1 小时</option>
              <option value={120}>2 小时</option>
              {runningThreadId && <option value="task">到当前任务结束（最多 2 小时）</option>}
            </AssistantSelect>
          </label>
          <button type="button" className="primary-button" disabled={controlsDisabled} onClick={() => void run('screen', async () => {
            updateStatus(await deviceRequest<DeviceStatus>(config, 'power/hold', { minutes, threadId: runningThreadId }));
            return 'Windows 已接收熄屏请求，保持唤醒已启用。';
          })}>熄屏挂机</button>
        </div>}
        {status?.awakeUntil && <div className="computer-hold-status">
          <p className="computer-feedback" data-tone={outdated ? undefined : 'success'}>{outdated ? '上次显示保持至 ' : '最晚保持至 '} {new Date(status.awakeUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
          <button type="button" className="secondary-button" disabled={controlsDisabled} onClick={releaseHold}>停止挂机</button>
        </div>}
        {computerControls && !outdated && status?.shutdownPending && <p role="status" className="utility-muted">已提交关机请求，正在核对电脑状态。请留意 Windows 保存提示。</p>}
        {computerControls && status?.shutdownError
          ? <p className="computer-feedback" data-tone="error" role="alert">{status.shutdownError}</p>
          : feedbackFor('screen')}
        {confirmShutdown && computerControls && <ConfirmationDialog title="关闭电脑？" icon={<PowerIcon />} tone="danger"
          confirmLabel="关闭电脑" pendingLabel="正在请求关机…" disabled={controlsDisabled || status?.shutdownPending}
          onClose={() => setConfirmShutdown(false)} onConfirm={async () => {
            const result = await deviceRequest<{ requested: boolean }>(config, 'power/shutdown', { confirm: true });
            if (!result.requested) throw new Error('电脑未确认关机请求。');
            if (status) updateStatus({ ...status, shutdownPending: true, shutdownError: undefined });
          }}>
          <p>Windows 将正常关机，正在运行的任务和手机连接会中断。请先保存工作。</p>
          <p>下次使用时需要在电脑上开机并登录。</p>
        </ConfirmationDialog>}
      </section>}
      {section === 'transfer' && canShare && <section className="computer-utility" aria-busy={activeTool === 'share'}>
        <ComputerCardHeading title="发送到电脑" icon={<UploadIcon />} />
        <UploadFiles key={transferScope ?? cacheScope(config.serverUrl, config.pairingToken)} config={config} connected={connected}
          route={transferRoute} disabled={disabled || !connected} onComplete={onUploaded} />
        {status?.shareError && <p className="computer-feedback" data-tone="error" role="alert">{status.shareError}</p>}
        {(status?.receiveFolder || Capacitor.isNativePlatform()) && <div className="computer-disclosure">
          <button className="computer-disclosure-trigger" type="button" aria-expanded={receiveSettingsOpen}
            aria-controls={receiveSettingsId} onClick={() => setReceiveSettingsOpen(open => !open)}>
            接收设置<ChevronDownIcon aria-hidden="true" />
          </button>
          <div className="computer-disclosure-panel disclosure-motion" id={receiveSettingsId} inert={!receiveSettingsOpen}>
            <div className="computer-disclosure-content">
              <div className="computer-receive-settings">
                {status?.receiveFolder && <div className="computer-setting-row"><span><strong>保存位置</strong><small>{status.receiveFolder}{status.autoOpen ? ' · 接收后打开' : ''}</small></span></div>}
                {Capacitor.isNativePlatform() && <label className="computer-setting-row computer-switch">
                  <span><strong>系统分享后直接发送</strong><small>在手机分享菜单中选择「发送到电脑」。</small></span>
                  <input type="checkbox" role="switch" checked={quickShare} disabled={savingQuickShare} onChange={event => {
                    const enabled = event.target.checked;
                    setSavingQuickShare(true);
                    setFeedback(undefined);
                    void Preferences.set({ key: QUICK_SHARE_KEY, value: enabled ? '1' : '0' })
                      .then(() => setQuickShare(enabled))
                      .catch(error => setFeedback({ tool: 'share', text: message(error), error: true }))
                      .finally(() => setSavingQuickShare(false));
                  }} />
                </label>}
              </div>
            </div>
          </div>
        </div>}
        {feedbackFor('share')}
      </section>}
  </div>;
}

export function ComputerControlSwitch({ label, icon, checked, disabled, pending, error, onToggle }: {
  label: string;
  icon: ReactNode;
  checked?: boolean;
  disabled: boolean;
  pending: boolean;
  error?: string;
  onToggle: () => void;
}) {
  return <div className="computer-control-item">
    <button type="button" className="computer-control-button computer-control-switch" role="switch"
      aria-label={checked === undefined ? `${label}，状态未确认` : undefined}
      aria-checked={checked === true} aria-busy={pending} disabled={disabled || checked === undefined} onClick={onToggle}>
      {icon}<span>{label}</span>
      <span className={pending ? 'computer-control-spinner' : 'computer-control-track'}
        data-unknown={checked === undefined || undefined} aria-hidden="true" />
    </button>
    {error && <small className="computer-control-error" role="alert">{error}</small>}
  </div>;
}

export function DevicePowerDialog({ config, phase, threadId, onClose }: {
  config: RemoteConfig;
  phase: ConnectionPhase;
  threadId: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { status, updateStatus } = useDeviceStatus(config, phase === 'connected');
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  return <dialog className="session-dialog" ref={dialog} data-draggable-sheet
    onClose={event => afterDialogClose(event, onClose)} aria-labelledby="device-power-title">
    <div className="session-sheet device-power-sheet">
      <SheetGrip dialogRef={dialog} />
      <header className="sheet-title-row">
        <h2 id="device-power-title">熄屏挂机</h2>
        <button className="icon-button nav-icon-button" type="button" aria-label="关闭" onClick={() => dialog.current?.close()}><CloseIcon /></button>
      </header>
      <DeviceTools config={config} status={status} updateStatus={updateStatus} runningThreadId={threadId} connected={phase === 'connected'} />
    </div>
  </dialog>;
}

function message(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'AbortError' || error instanceof TypeError) return '未收到电脑回执，请检查连接后重试。';
  return error.message;
}
