import { ConfirmationDialog } from './ConfirmationDialog';
import { hostActivationConfirmed, verifiedRollbackTarget } from '../lib/updates';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FloatingNotice } from './HomeNoticeStack';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest, type DeviceStatus } from '../lib/deviceTools';
import { hostCompatibility, CompanionUpdate, applyPhoneProgress, cancellableAttempt, checkLatestRelease, compareReleaseVersions, hostUpdateRunning, installPhoneRelease, releasePage, type DownloadBytes, type HostUpdate, type PhoneUpdateProgress, type RemoteRelease, type StartupUpdate } from '../lib/updates';
import { AlertIcon, CheckIcon, CloseIcon, GaugeIcon, UpdateIcon } from './Icons';
import type { ConnectionPhase } from '../types/protocol';
import { defaultNetwork, type DefaultNetwork } from '../lib/defaultNetwork';

type CheckResult = { ms: number; error?: string; skipped?: boolean };
const checks = ['Windows 配套服务', '对话通道'] as const;

interface DiagnosticProps {
  config: RemoteConfig; sync: () => Promise<void>; endpoint: string; routeLabel: string;
  phase: ConnectionPhase; onReconnect: () => void;
}

export function ConnectionDiagnostics(props: DiagnosticProps) {
  const [network, setNetwork] = useState<DefaultNetwork & { revision: number }>();

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;
    let active = true;
    let changed = false;
    function observe(value: DefaultNetwork) {
      if (!active) return;
      setNetwork(previous => previous?.id === value.id && previous.cellular === value.cellular
        ? previous : { ...value, revision: (previous?.revision ?? 0) + 1 });
    }
    const listener = defaultNetwork.addListener('changed', value => {
      changed = true;
      observe(value);
    });
    void defaultNetwork.getCurrent().then(value => {
      if (!changed) observe(value);
    }).catch(() => undefined);
    return () => { active = false; void listener.then(handle => handle.remove()).catch(() => undefined); };
  }, []);

  // Replacing the checks also isolates late replies from the previous network.
  return <NetworkChecks key={network?.revision ?? 0} {...props} network={network} />;
}

function NetworkChecks({ config, sync, endpoint, routeLabel, phase, onReconnect, network }: DiagnosticProps & { network?: DefaultNetwork }) {
  const [results, setResults] = useState<Partial<Record<(typeof checks)[number], CheckResult>>>();
  const running = Boolean(results && Object.keys(results).length < checks.length);
  const failed = checks.filter(key => results?.[key]?.error && !results[key]?.skipped);
  const passed = checks.filter(key => results?.[key] && !results[key]?.error);
  function run(failedOnly = false) {
    if (running) return;
    const remaining = failedOnly ? { ...results } : {};
    if (failedOnly) for (const key of failed) delete remaining[key];
    setResults(remaining);
    const operations: [() => Promise<void>, () => Promise<{ skipped: boolean; error: string } | void>] = [
      async () => { await deviceRequest<DeviceStatus>(config, 'status'); },
      async () => {
        if (phase !== 'connected') return { skipped: true, error: '手机尚未和电脑建立对话连接。' };
        await sync();
      },
    ];
    checks.forEach((check, index) => {
      if (failedOnly && !failed.includes(check)) return;
      const started = performance.now();
      void Promise.resolve().then(operations[index]!).then(
        result => setResults(current => ({ ...current, [check]: {
          ms: performance.now() - started,
          ...(result && 'skipped' in result ? result : {}),
        } })),
        error => setResults(current => ({ ...current, [check]: {
          ms: performance.now() - started,
          error: error instanceof Error && error.name !== 'AbortError' ? error.message : '请求超时。',
        } })),
      );
    });
  }

  return <div className="connection-diagnostics" aria-busy={running}>
    <div className="computer-setting-row connection-route">
      <span><small>{phase === 'connected' ? routeLabel : '当前检测地址'}</small><strong title={endpoint}>{endpoint || '等待连接'}</strong></span>
      <button className="connection-check-button" type="button" disabled={running} onClick={() => run()}>
        <GaugeIcon aria-hidden="true" /><span>{running ? '正在自检…' : results ? '重新自检' : '连接自检'}</span>
      </button>
    </div>
    {network && <p className="utility-muted" role="status">手机网络 · {
      !network.id ? '无可用网络' : network.cellular ? '移动数据' : 'Wi-Fi 或其他网络'
    }</p>}
    {results && !running && <div className="computer-retry">
      <span role="status">{passed.length === checks.length ? '服务与对话通道正常' :
        passed.length + '/' + checks.length + ' 项通过' + (failed.length ? ' · ' + failed.length + ' 项失败' : ' · 等待连接')}</span>
      {failed.length > 0 && <button type="button" className="dock-link" onClick={() => run(true)}>重试失败项</button>}
    </div>}
    {results && <dl className="computer-check-results computer-reveal" aria-live="polite">{checks.map(check => {
      const result = results[check];
      return <div key={check}>
        <dt>{check}</dt>
        <dd className="computer-status-pill" data-tone={!result || result.skipped ? undefined : result.error ? 'error' : 'success'}>
          {result?.skipped ? '等待连接' : result ? `${result.error ? '失败' : '通过'} · ${Math.round(result.ms)} ms` : '检测中…'}</dd>
        {result?.error && <small>{result.error}</small>}
      </div>;
    })}</dl>}
    {results && !running && results['Windows 配套服务']?.error && <p className="utility-muted" role="status">
      当前地址未返回有效回执。确认手机有网络、Windows 配套服务正在运行，再尝试其他已配置路线。
    </p>}
    {phase !== 'connected' && results && !running && !results['Windows 配套服务']?.error && <p className="utility-muted" role="status">
      电脑已返回回执，对话连接尚未建立。可以重新连接，等连接成功后再检查 Codex。
    </p>}
    {phase !== 'connected' && <button className="secondary-button" type="button" onClick={onReconnect}>尝试已配置的连接路线</button>}
  </div>;
}

const failureLabels = {
  metadata: '读取版本信息失败，请检查网络后重试。',
  download: '电脑下载安装包时中断，请重试或在电脑使用本地包。',
  integrity: '电脑安装包校验失败，已阻止安装。请重新下载。',
  extract: '电脑安装包解压失败，请检查磁盘空间和目录权限。',
  activation: '新版服务未能就绪，请检查电脑上的服务和更新日志。',
};

const hostUpdateLabels: Record<HostUpdate['stage'], string> = {
  pending: '电脑已收到更新请求。',
  downloading: '正在下载电脑更新…',
  switching: '配套服务正在切换版本，手机会自动重连。',
  completed: '电脑配套服务更新完成。',
  cancelled: '已取消电脑更新。',
  failed: '电脑更新未完成，可重试或手动安装。',
};

type UpdateTone = 'success' | 'info' | 'error';

function UpdateToast({ text, tone, transient, dismissible, progress, children, onDismiss }: {
  text: string;
  tone: UpdateTone;
  transient: boolean;
  dismissible: boolean;
  progress?: ReactNode;
  children?: ReactNode;
  onDismiss: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (!transient || leaving) return;
    const timer = setTimeout(() => setLeaving(true), 3600);
    return () => clearTimeout(timer);
  }, [transient, leaving, text]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => dismiss.current(), 160);
    return () => clearTimeout(timer);
  }, [leaving]);
  const Icon = tone === 'success' ? CheckIcon : tone === 'error' ? AlertIcon : UpdateIcon;
  return <FloatingNotice>
    <div className="update-toast" data-tone={tone} data-leaving={leaving || undefined} data-progress={Boolean(progress) || undefined} data-actions={Boolean(children) || undefined}>
      <span className="update-toast-icon"><Icon aria-hidden="true" /></span>
      <p role="status">{text}</p>
      {dismissible && <button type="button" className="nav-icon-button update-toast-close"
        aria-label="关闭更新提示" onClick={() => setLeaving(true)}><CloseIcon /></button>}
      {progress && <div className="update-progress-list">{progress}</div>}
      {children && <div className="update-toast-actions">{children}</div>}
    </div>
  </FloatingNotice>;
}

function downloadSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export function DownloadProgress({ label, detail, bytes, onCancel }: {
  label: string; detail: string; bytes?: DownloadBytes; onCancel?: () => Promise<void>;
}) {
  const lock = useRef(false);
  const [cancelling, setCancelling] = useState(false);
  const [failure, setFailure] = useState(false);
  async function cancel() {
    if (!onCancel || lock.current) return;
    lock.current = true;
    setCancelling(true);
    setFailure(false);
    try { await onCancel(); }
    catch { setFailure(true); }
    finally {
      lock.current = false;
      setCancelling(false);
    }
  }
  const loaded = bytes?.downloadedBytes;
  const total = bytes?.totalBytes;
  const hasLoaded = typeof loaded === 'number' && Number.isSafeInteger(loaded) && loaded >= 0;
  const hasTotal = typeof total === 'number' && Number.isSafeInteger(total) && total > 0;
  const fraction = hasLoaded && hasTotal ? Math.min(1, loaded / total) : undefined;
  const percent = fraction === undefined ? undefined : Math.floor(fraction * 100);
  const sizes = hasLoaded ? (hasTotal ? `${downloadSize(loaded)} / ${downloadSize(total)}` : downloadSize(loaded)) : '';
  return <div className="update-download" data-cancellable={Boolean(onCancel) || undefined}>
    <div className="update-download-caption">
      <span><strong>{label}</strong><small>{cancelling ? '正在取消…' : detail}</small></span>
      {percent !== undefined && <strong className="update-download-percent">{percent}%</strong>}
    </div>
    <div className="update-download-track" role="progressbar" aria-label={`${label}下载进度`}
      aria-valuenow={percent} aria-valuetext={percent !== undefined ? `${percent}%，${sizes}` : sizes || detail}
      data-indeterminate={fraction === undefined || undefined}>
      <span style={fraction === undefined ? undefined : { transform: `scaleX(${fraction})` }} />
    </div>
    {sizes && <small className="update-download-size">{sizes}</small>}
    {onCancel && <button type="button" className="nav-icon-button update-download-cancel"
      aria-label={'取消' + label + ' 下载'} disabled={cancelling} onClick={() => void cancel()}>
      <CloseIcon aria-hidden="true" />
    </button>}
    {failure && onCancel && <small role="status" className="update-download-warning">取消尚未确认，请检查进度后重试。</small>}
  </div>;
}

export function UpdatePanel({ hostVersion, config, connected, open, hostUpdateSupported, requestedUpdate, onUpdateStarted }: {
  hostVersion: string; config: RemoteConfig; connected: boolean; open: boolean; hostUpdateSupported?: boolean;
  requestedUpdate?: StartupUpdate; onUpdateStarted: () => void;
}) {
  const [mobileVersion, setMobileVersion] = useState('');
  const [release, setRelease] = useState<RemoteRelease>();
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState<'phone' | 'host'>();
  const [hostUpdate, setHostUpdate] = useState<HostUpdate>();
  // A response sampled before cancellation or a retry must not resurrect the previous download.
  const hostRevision = useRef(0);
  const [hostUnknown, setHostUnknown] = useState(false);
  const [statusRequest, retryStatus] = useState(0);
  const phoneRevision = useRef(0);
  const [error, setError] = useState('');
  const [phoneStatus, setPhoneStatus] = useState('');
  const [phoneProgress, setPhoneProgress] = useState<PhoneUpdateProgress>();
  const [dismissed, setDismissed] = useState(false);
  const [confirmation, setConfirmation] = useState<RemoteRelease>();
  const [rollbackTarget, setRollbackTarget] = useState<string>();
  const [rollback, setRollback] = useState<{ from: string; version: string }>();
  const appliedRequest = useRef<StartupUpdate | undefined>(undefined);
  const native = Capacitor.getPlatform() === 'android';
  useEffect(() => {
    if (native) void CapacitorApp.getInfo().then(info => setMobileVersion(info.version)).catch(() => undefined);
  }, [native]);
  useEffect(() => {
    if (!native) return;
    let mounted = true;
    let receivedEvent = false;
    const listener = CompanionUpdate.addListener('downloadProgress', progress => {
      receivedEvent = true;
      if (!mounted) return;
      if (progress.stage !== 'idle') setDismissed(false);
      setPhoneProgress(previous => applyPhoneProgress(previous, progress));
    });
    void listener.then(async () => {
      const progress = await CompanionUpdate.getProgress();
      if (mounted && !receivedEvent && progress.stage !== 'idle') setPhoneProgress(progress);
    }).catch(() => undefined);
    return () => {
      mounted = false;
      void listener.then(handle => handle.remove()).catch(() => undefined);
    };
  }, [native]);
  const watchingHost = hostUpdateRunning(hostUpdate);
  useEffect(() => {
    if ((!open || !hostUpdateSupported) && !watchingHost) return;
    let valid = true;
    let misses = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const revision = hostRevision.current;
      const result = await deviceRequest<{ update?: HostUpdate; rollbackTarget?: string }>(config, 'update/status').catch(() => undefined);
      if (!valid) return;
      if (revision !== hostRevision.current) {
        if (watchingHost || rollbackTarget === undefined) timer = setTimeout(() => void refresh(), 900);
        return;
      }
      const update = result?.update;
      // undefined means the first read is still outstanding, '' means no verified offer.
      setRollbackTarget(verifiedRollbackTarget(hostVersion, result?.rollbackTarget) ?? '');
      if (watchingHost && hostUpdate && !hostUpdateRunning(update)
          && (update?.version !== hostUpdate.version || update.stage === 'completed')) {
        if (hostActivationConfirmed(connected, hostVersion, hostUpdate.version)) {
          setHostUpdate({ version: hostUpdate.version, stage: 'completed' });
          setHostUnknown(false);
        } else if (++misses >= 4) {
          // Keep the receipt and its cancellation ID. Only poll while visible after a long interruption.
          setHostUnknown(true);
          if (connected && open) timer = setTimeout(() => void refresh(), 30_000);
        } else timer = setTimeout(() => void refresh(), 2500);
        return;
      }
      misses = 0;
      setHostUnknown(!result);
      if (update) {
        if (hostUpdateRunning(update)) setDismissed(false);
        // A historical receipt is only relevant while following that update.
        setHostUpdate(previous => hostUpdateRunning(update) || previous?.version === update.version ? update : previous);
      }
      if (hostUpdateRunning(update)) {
        timer = setTimeout(() => void refresh(), update?.stage === 'switching' || !result ? 2500 : 900);
      }
    }
    void refresh();
    return () => { valid = false; clearTimeout(timer); };
  }, [config, hostUpdateSupported, watchingHost, connected, open, statusRequest, hostUpdate?.version, hostVersion]);

  async function check() {
    hostRevision.current++;
    setBusy(true);
    setRelease(undefined);
    setHostUpdate(undefined);
    setError('');
    setPhoneStatus('');
    setDismissed(false);
    try {
      setRelease(await checkLatestRelease());
    } catch {
      setError('暂时无法连接 GitHub。可以重试，或从发布页手动下载安装包。');
    } finally {
      setBusy(false);
    }
  }

  async function updatePhone(target = release) {
    if (!target?.androidSha256) return;
    phoneRevision.current++;
    setInstalling('phone');
    setError('');
    setPhoneStatus('');
    try {
      const result = await installPhoneRelease(target.version, target.androidSha256, target.androidBytes);
      if (result.state === 'cancelled') {
        setPhoneProgress(undefined);
        setPhoneStatus('已取消手机更新。');
      } else if (result.state === 'inProgress') {
        const current = await CompanionUpdate.getProgress().catch(() => undefined);
        if (current && current.stage !== 'idle') setPhoneProgress(current);
        else setPhoneStatus('手机更新已提交，请查看系统安装界面。');
      } else {
        setPhoneProgress(undefined);
        setPhoneStatus(result.state === 'permission'
          ? '允许安装应用后，返回再点「更新手机」。'
          : '请在 Android 安装界面确认更新。');
      }
    } catch (failure) {
      setPhoneProgress(undefined);
      setError(failure instanceof Error ? failure.message : '手机更新失败，请重试。');
    } finally {
      setInstalling(undefined);
    }
  }

  async function updateHost(target: { version: string }, rollbackFrom?: string) {
    if (rollbackFrom && (!connected || hostVersion !== rollbackFrom || !hostUpdateSupported ||
        !verifiedRollbackTarget(hostVersion, target.version) || rollbackTarget !== target.version || hostUnknown || watchingHost))
      throw new Error('电脑状态已变化，请重新核对版本。');
    setInstalling('host');
    setError('');
    setDismissed(false);
    try {
      const revision = ++hostRevision.current;
      const started = rollbackFrom
        ? await deviceRequest<HostUpdate>(config, 'update/rollback', { from: rollbackFrom, version: target.version, confirm: true })
        : await deviceRequest<HostUpdate>(config, 'update/start', { version: target.version, cancellable: true });
      if (started.version !== target.version) throw new Error('电脑返回的版本不匹配，请重新核对。');
      if (revision === hostRevision.current) {
        hostRevision.current++;
        setHostUnknown(false);
        setHostUpdate(started);
        setPhoneStatus('');
        if (rollbackFrom) setRelease(undefined);
      }
    } catch (failure) {
      retryStatus(n => n + 1);
      throw failure;
    } finally { setInstalling(undefined); }
  }

  useEffect(() => {
    if (!open || !requestedUpdate || appliedRequest.current === requestedUpdate) return;
    appliedRequest.current = requestedUpdate;
    onUpdateStarted();
    setRelease(requestedUpdate.release);
    setDismissed(false);
    async function apply(update: StartupUpdate) {
      if (update.host && connected) {
        const supported = hostUpdateSupported ?? (await deviceRequest<DeviceStatus>(config, 'status').catch(() => undefined))?.hostUpdateSupported;
        if (supported) {
          try { await updateHost(update.release); }
          catch (failure) {
            setError(failure instanceof Error ? failure.message : '电脑更新请求失败，请重试。');
            return;
          }
        }
      }
      if (update.phone && native) await updatePhone(update.release);
    }
    void apply(requestedUpdate);
  }, [requestedUpdate, onUpdateStarted, config, connected, hostUpdateSupported, native, open]);

  const phoneAttempt = cancellableAttempt(phoneProgress);
  const hostAttempt = cancellableAttempt(hostUpdate);
  async function cancelPhone(attemptId: string) {
    const revision = phoneRevision.current;
    const result = await CompanionUpdate.cancel({ attemptId });
    if (!result.cancelled) throw new Error('Cancellation not confirmed');
    if (phoneRevision.current !== revision) return;
    setPhoneProgress(current => current?.attemptId === attemptId ? undefined : current);
    setPhoneStatus('已取消手机更新。');
  }
  async function cancelHost(attemptId: string) {
    const revision = ++hostRevision.current;
    const result = await deviceRequest<HostUpdate>(config, 'update/cancel', { attemptId });
    if (revision !== hostRevision.current) return;
    if (result.stage !== 'cancelled') throw new Error('Cancellation not confirmed');
    hostRevision.current++;
    setHostUpdate(current => current?.attemptId === attemptId ? result : current);
  }

  const mobileComparison = release ? compareReleaseVersions(mobileVersion, release.version) : undefined;
  const hostComparison = release ? compareReleaseVersions(hostVersion, release.version) : undefined;
  const phoneUpdate = mobileComparison !== undefined && mobileComparison < 0;
  const computerUpdate = hostComparison !== undefined && hostComparison < 0
    && !(hostUpdate?.stage === 'completed' && hostUpdate.version === release?.version);
  const available = phoneUpdate || computerUpdate;
  const upToDate = mobileComparison !== undefined && hostComparison !== undefined ? '已是最新版本'
    : mobileComparison !== undefined ? '手机已是最新版本'
    : hostComparison !== undefined ? '电脑已是最新版本' : '暂时无法确认已安装版本';
  const phoneDownloading = installing === 'phone' || phoneProgress !== undefined;
  const hostDownloading = hostUpdate?.stage === 'pending' || hostUpdate?.stage === 'downloading';
  const cancelledPhone = phoneStatus === '已取消手机更新。';
  const cancelledHost = hostUpdate?.stage === 'cancelled';
  const updateProgress = phoneDownloading && hostDownloading ? '正在更新手机和电脑…'
    : phoneDownloading ? cancelledHost ? '电脑更新已取消，手机仍在更新。' : '正在更新手机…'
    : hostDownloading && cancelledPhone ? '手机更新已取消，电脑仍在更新。'
    : installing === 'host' ? '正在请求电脑更新…' : undefined;
  const message = (hostUnknown && watchingHost ? '电脑更新状态未知，请重新核对。' : undefined) || updateProgress || (watchingHost && hostUpdate ? hostUpdateLabels[hostUpdate.stage] : undefined) || error
    || (cancelledHost && cancelledPhone ? '已取消手机和电脑更新。'
      : hostUpdate?.stage === 'failed' ? (hostUpdate.failure ? failureLabels[hostUpdate.failure] : hostUpdateLabels.failed)
      : phoneStatus || (hostUpdate ? hostUpdateLabels[hostUpdate.stage] : undefined))
    || (release && (available ? `发现新版本 ${release.version}` : upToDate));
  const pending = Boolean(installing) || watchingHost || phoneDownloading;
  const tone: UpdateTone = pending ? 'info' : error || hostUpdate?.stage === 'failed' ? 'error'
    : !available && !phoneStatus && (hostUpdate?.stage === 'completed' ||
      mobileComparison !== undefined || hostComparison !== undefined) ? 'success' : 'info';
  const showActions = available && !pending;
  const transient = !pending && !showActions && !phoneStatus && tone !== 'error';
  const canCheck = !busy && !pending;
  const offeredRollback = connected && hostUpdateSupported && !hostUnknown
    && verifiedRollbackTarget(hostVersion, rollbackTarget);
  const canRollback = canCheck && offeredRollback;
  const awaitingOffer = connected && hostUpdateSupported !== false && !hostUnknown && rollbackTarget === undefined;
  return <section className="computer-update-content" aria-label="当前设备版本" aria-busy={busy || pending}>
    <dl className="computer-versions">
      <div className="computer-setting-row"><dt>手机</dt><dd>{mobileVersion || (native ? '待读取' : '浏览器预览')}
        <small className="version-state">{phoneDownloading ? phoneProgress?.stage === 'verifying' ? '正在校验' : '正在更新'
          : phoneStatus || (mobileComparison == null ? '' : phoneUpdate ? '可更新至 ' + release?.version : '已是最新')}</small></dd></div>
      <div className="computer-setting-row"><dt>电脑</dt><dd>{hostVersion || '待连接'}
        <small className="version-state">{hostUnknown ? '更新状态待核对' : installing === 'host' ? '正在请求更新'
          : hostUpdate && (watchingHost || !release || hostUpdate.version === release.version) ? hostUpdateLabels[hostUpdate.stage]
          : hostComparison == null ? '' : computerUpdate ? '可更新至 ' + release?.version : '已是最新'}</small></dd></div>
    </dl>
    <p className="utility-muted version-compatibility">{hostCompatibility(hostVersion, mobileVersion, connected, release)}</p>
    {awaitingOffer && <div aria-hidden="true" className="secondary-button update-check-button" style={{ visibility: 'hidden' }} />}
    {offeredRollback && <button type="button" className="secondary-button update-check-button" disabled={!canRollback}
      onClick={() => setRollback({ from: hostVersion, version: offeredRollback })}>回退电脑服务至 {offeredRollback}…</button>}
    {hostUnknown && !watchingHost && <button type="button" className="secondary-button update-check-button"
      onClick={() => retryStatus(n => n + 1)}>重新核对电脑更新状态</button>}
    <button className="secondary-button update-check-button" type="button" disabled={!canCheck} onClick={() => void check()}>
      {busy && <span className="update-check-spinner" aria-hidden="true" />}{busy ? '正在检查…' : '检查更新'}
    </button>
    {!dismissed && message && <UpdateToast text={message} tone={tone} transient={transient}
      dismissible={!pending && !transient} onDismiss={() => setDismissed(true)}
      progress={phoneDownloading || hostDownloading ? <>
        {phoneDownloading && <DownloadProgress key={'phone-' + phoneAttempt} label="手机 APK" bytes={phoneProgress}
          onCancel={phoneAttempt ? () => cancelPhone(phoneAttempt) : undefined}
          detail={phoneProgress?.stage === 'verifying' ? '正在校验' : phoneProgress?.stage === 'downloading' ? '下载中' : '准备下载'} />}
        {hostDownloading && <DownloadProgress key={'host-' + hostAttempt} label="电脑 ZIP" bytes={hostUpdate}
          onCancel={hostAttempt ? () => cancelHost(hostAttempt) : undefined}
          detail={hostUnknown ? '上次进度 · 等待核对' : hostUpdate.stage === 'pending' ? '等待电脑响应'
            : hostUpdate.totalBytes && hostUpdate.downloadedBytes === hostUpdate.totalBytes ? '正在校验和解压' : '下载中'} />}
      </> : undefined}>
      {hostUnknown && watchingHost ? <button type="button" className="secondary-button"
        onClick={() => retryStatus(n => n + 1)}>重新核对电脑更新状态</button>
        : (showActions || tone === 'error') && <>
        {showActions && phoneUpdate && (native && release?.androidSha256
          ? <button className="primary-button" type="button" onClick={() => void updatePhone()}>更新手机</button>
          : release?.android && <a className="primary-button" href={release.android} target="_blank" rel="noreferrer">下载 APK</a>)}
        {showActions && computerUpdate && (connected && hostUpdateSupported && release?.windows
          ? <button className="primary-button" type="button" onClick={() => setConfirmation(release)}>更新电脑</button>
          : release?.windows && <a className="primary-button" href={release.windows} target="_blank" rel="noreferrer">下载 Windows ZIP</a>)}
        {tone === 'error' && release?.android &&
          <a className="update-release-link" href={release.android} target="_blank" rel="noreferrer">手动下载 APK</a>}
        <a className="update-release-link" href={release?.url ?? releasePage} target="_blank" rel="noreferrer">GitHub 发布页</a>
      </>}
    </UpdateToast>}
    {confirmation && <ConfirmationDialog title="更新电脑配套服务？" icon={<UpdateIcon />}
      confirmLabel="更新电脑" pendingLabel="正在请求更新…" disabled={!connected}
      onConfirm={() => updateHost(confirmation)} onClose={() => setConfirmation(undefined)}>
      <p>安装 <strong>{confirmation.version}</strong> 时电脑配套服务会短暂重启，完成后手机会自动重连。</p>
    </ConfirmationDialog>}
    {rollback && <ConfirmationDialog title="回退 Windows 配套服务？" icon={<UpdateIcon />} tone="danger"
      confirmLabel="确认回退" pendingLabel="正在请求回退…" disabled={canRollback !== rollback.version || rollback.from !== hostVersion}
      onConfirm={() => updateHost(rollback, rollback.from)} onClose={() => setRollback(undefined)}>
      <p>将从 {rollback.from} 回退到 <strong>{rollback.version}</strong>。配套服务会短暂重启，手机自动重连。请先等当前任务结束。</p>
      <p>Codex 桌面和手机应用保持原版本。切号复核、兼容性检测和实验资源显示等新版功能将暂时受限。</p>
    </ConfirmationDialog>}
  </section>;
}
