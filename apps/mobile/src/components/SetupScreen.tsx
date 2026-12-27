import { ConfirmationDialog } from './ConfirmationDialog';
import { DevicePairingDialog } from './DevicePairingDialog';
import { DisclosurePanel } from './DisclosurePanel';
import { NotificationSettingsSheet } from './NotificationSettingsSheet';
import { Capacitor } from '@capacitor/core';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { DEFAULT_SERVER_URL, normalizeLocalUrl, normalizeServerUrl, saveRemoteConfig, storageDescription, toWebSocketUrl, type RemoteConfig } from '../lib/configStore';
import { ArrowLeftIcon, BellIcon, ChevronDownIcon, ChevronRightIcon, DumbbellIcon, EditIcon, EyeIcon, QrCodeIcon, ShieldIcon, TrashIcon, UpdateIcon } from './Icons';

import type { RoutePoint } from '../lib/sessionTools';
import { RouteTimeline } from './SessionTools';

interface SetupScreenProps {
  routeLog?: RoutePoint[];
  initialConfig?: RemoteConfig | null;
  onSaved: (config: RemoteConfig) => void;
  onCancel?: () => void;
  onOpenTraining?: () => void;
  onOpenNotes?: () => void;
  onForget?: () => Promise<void>;
  onClearRemoteData?: () => Promise<void>;
  onFullRefresh?: () => Promise<void>;
}

export function backupErrorField(reason: unknown, serverUrl: string, localUrl: string) {
  if (!(reason instanceof Error)) return;
  // Both inputs can produce the same native URL error. Check the main address
  // first, in the same order as saveRemoteConfig, before opening the panel.
  try { toWebSocketUrl(serverUrl); } catch { return; }
  try { normalizeLocalUrl(localUrl); } catch { return 'local'; }
  if (reason.message.startsWith('备用远程地址')) return 'backup';
  if (reason.message.includes('rovedock-mobile 密码')) return 'password';
  if (reason.message.includes('EMQX')) return 'emqx';
}

export function SetupScreen({ routeLog, initialConfig, onSaved, onCancel, onOpenTraining, onOpenNotes, onForget, onFullRefresh, onClearRemoteData }: SetupScreenProps) {
  const [serverUrl, setServerUrl] = useState(initialConfig?.serverUrl ?? DEFAULT_SERVER_URL);
  const [localUrl, setLocalUrl] = useState(initialConfig?.localUrl ?? '');
  const [backupUrl, setBackupUrl] = useState(initialConfig?.backupUrl ?? '');
  const [emqxHost, setEmqxHost] = useState(initialConfig?.emqxHost ?? '');
  const [emqxPassword, setEmqxPassword] = useState('');
  const [pairingToken, setPairingToken] = useState(initialConfig?.pairingToken ?? '');
  const [showToken, setShowToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<'refresh' | 'forget' | 'clear'>();
  const [showPairing, setShowPairing] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const android = Capacitor.getPlatform() === 'android';
  const [manualOpen, setManualOpen] = useState(Boolean(initialConfig));
  const [lanExpanded, setLanExpanded] = useState(false);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const lanId = useId();
  const maintenanceId = useId();
  const manualHeadingId = useId();
  const tokenId = useId();
  const address = useRef<HTMLInputElement>(null);
  const token = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!showToken) return;
    const conceal = () => setShowToken(false);
    const timer = window.setTimeout(conceal, 30_000);
    document.addEventListener('visibilitychange', conceal);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', conceal);
    };
  }, [showToken]);
  const lanPanel = useRef<HTMLDivElement>(null);
  const edited = serverUrl !== (initialConfig?.serverUrl ?? DEFAULT_SERVER_URL)
    || localUrl !== (initialConfig?.localUrl ?? '') || backupUrl !== (initialConfig?.backupUrl ?? '')
    || emqxHost !== (initialConfig?.emqxHost ?? '') || !!emqxPassword
    || pairingToken !== (initialConfig?.pairingToken ?? '');
  const hasMaintenance = Boolean(onFullRefresh || onForget || onClearRemoteData);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setShowToken(false);
    setSaving(true);
    setError('');
    try {
      const saved = await saveRemoteConfig({
        serverUrl: normalizeServerUrl(serverUrl),
        localUrl,
        backupUrl,
        emqxHost,
        routeMode: initialConfig?.emqxHost === emqxHost ? initialConfig.routeMode : 'smart',
        pairingToken,
      }, emqxPassword);
      setEmqxPassword('');
      onSaved(saved);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '配置保存失败');
      const field = backupErrorField(reason, serverUrl, localUrl);
      if (field && (android || field === 'local' || field === 'backup')) {
        setLanExpanded(true);
        requestAnimationFrame(() => lanPanel.current?.querySelector<HTMLInputElement>(`[data-backup-field="${field}"]`)?.focus());
      } else {
        try {
          toWebSocketUrl(serverUrl);
          if (reason instanceof Error && reason.message.includes('令牌')) token.current?.focus();
        } catch { address.current?.focus(); }
      }
    } finally {
      setSaving(false);
    }
  }

  const pairingAction = <button className={initialConfig ? 'setup-option' : 'setup-option setup-pairing-button'} type="button" aria-haspopup="dialog" aria-label="扫码配对"
    disabled={saving} onClick={() => setShowPairing(true)}>
    <span className="setup-option-icon"><QrCodeIcon /></span>
    <span className="setup-row-copy"><strong>扫码配对</strong><small>打开电脑「设备配对」，扫码或从相册选择</small></span>
    <ChevronRightIcon />
  </button>;

  return (
    <main className="setup-screen" data-entry-draft={edited || saving || showPairing || undefined}>
      <div className="setup-layout">
        <header className="setup-header">
          {onCancel
            ? <button className="nav-icon-button setup-back" type="button" onClick={onCancel} aria-label="返回"><ArrowLeftIcon /></button>
            : <img src="/logo.svg?v=5" alt="" className="setup-logo" />}
          <h1>{initialConfig ? '连接设置' : '连接电脑'}</h1>
        </header>

        {!initialConfig && pairingAction}
        {!initialConfig && <button className="setup-manual-link" type="button" aria-expanded={manualOpen}
          aria-controls="setup-manual" onClick={() => setManualOpen(open => !open)}>
          {manualOpen ? '收起手动连接' : '手动连接'} <ChevronRightIcon />
        </button>}
        <DisclosurePanel id="setup-manual" className="setup-manual-panel" open={manualOpen}>
          <form inert={saving} onSubmit={handleSubmit} className="setup-form setup-card setup-connection" aria-labelledby={manualHeadingId}>
            <h2 id={manualHeadingId}>{initialConfig ? '连接参数' : '手动连接'}</h2>
            <label>
              <span>服务器地址</span>
              <input
                ref={address}
                autoComplete="off"
                spellCheck={false}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); token.current?.focus(); }
                }}
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder="https://codex.example.com"
                autoCapitalize="none"
                autoCorrect="off"
                inputMode="url"
                enterKeyHint="next"
                required
              />
              <small>跨网连接使用固定 HTTPS 或 WSS 地址。</small>
            </label>
            <div className="setup-field">
              <label htmlFor={tokenId}>配对令牌</label>
              <div className="secret-input">
                <input
                  ref={token}
                  autoComplete="off"
                  spellCheck={false}
                  id={tokenId}
                  value={pairingToken}
                  onChange={(event) => setPairingToken(event.target.value)}
                  placeholder="粘贴主机端生成的令牌"
                  type={showToken ? 'text' : 'password'}
                  enterKeyHint="go"
                  autoCapitalize="none"
                  autoCorrect="off"
                  required
                />
                <button type="button" onClick={() => setShowToken((value) => !value)} aria-label={showToken ? '隐藏令牌' : '显示令牌'}>
                  <EyeIcon off={showToken} />
                </button>
              </div>
            </div>
            <div className="setup-lan">
              <button className="setup-lan-toggle" type="button" aria-expanded={lanExpanded} aria-controls={lanId} onClick={event => {
                if (lanExpanded && lanPanel.current?.contains(document.activeElement)) event.currentTarget.focus();
                setLanExpanded(open => !open);
              }}>
                <span>备用连接</span><small>{emqxHost.trim() ? 'EMQX' : localUrl.trim() || backupUrl.trim() ? '已填写' : '可选'}</small><ChevronDownIcon />
              </button>
              <div className="setup-lan-panel disclosure-motion" ref={lanPanel} id={lanId} inert={!lanExpanded}>
                <div className="setup-lan-content">
                  <label>
                    <span>手动局域网地址（可选）</span>
                    <input data-backup-field="local" value={localUrl} onChange={event => setLocalUrl(event.target.value)}
                      placeholder="http://192.168.0.103:18788" inputMode="url" enterKeyHint="next" autoCapitalize="none" autoCorrect="off" />
                    <small>使用固定 HTTPS 主地址时，可填写内网备用地址。</small>
                  </label>
                  <label>
                    <span>备用远程地址（可选）</span>
                    <input data-backup-field="backup" value={backupUrl} onChange={event => setBackupUrl(event.target.value)}
                      placeholder="https://computer.example.ts.net:8443" inputMode="url" enterKeyHint="done" autoCapitalize="none" autoCorrect="off" />
                    <small>填写同一台电脑的独立 HTTPS 入口，例如 Tailscale Serve。</small>
                  </label>
                  {android && <>
                    <label>
                      <span>EMQX 备用通道（可选）</span>
                      <input data-backup-field="emqx" value={emqxHost} onChange={e => { setEmqxHost(e.target.value); setEmqxPassword(''); }}
                        autoCapitalize="none" autoCorrect="off" inputMode="url" enterKeyHint="next" placeholder="概览页的连接域名" />
                      <small>按延迟与流量预算选路，可在电脑 → 连接详情调整。清空域名并保存即可关闭。</small>
                    </label>
                    {emqxHost.trim() && <label>
                      <span>rovedock-mobile 密码</span>
                      <input data-backup-field="password" type="password" value={emqxPassword} onChange={e => setEmqxPassword(e.target.value)}
                        autoComplete="off" enterKeyHint="done" placeholder={initialConfig?.emqxHost === emqxHost ? '已加密保存，留空不修改' : '请输入手机端 MQTT 密码'} />
                    </label>}
                  </>}
                </div>
              </div>
            </div>
            {error && <div className="form-error" role="alert">{error}</div>}
            <button className="primary-button setup-submit" type="submit" disabled={saving}>
              {saving ? '正在保存…' : '保存并连接'}
            </button>
          </form>
        </DisclosurePanel>
        {(initialConfig || onOpenTraining || onOpenNotes || hasMaintenance || android) && <div className="setup-card setup-options">
          {initialConfig && pairingAction}
          {android && <button className="setup-option" type="button" aria-haspopup="dialog" onClick={() => setShowNotifications(true)}>
            <span className="setup-option-icon"><BellIcon /></span>
            <span className="setup-row-copy"><strong>通知设置</strong><small>横幅、声音与静默提醒</small></span>
            <ChevronRightIcon />
          </button>}
          {onOpenTraining && <button className="setup-option" type="button" disabled={saving} onClick={onOpenTraining}>
            <span className="setup-option-icon"><DumbbellIcon /></span>
            <span className="setup-row-copy"><strong>先使用健身记录</strong><small>可离线记录训练</small></span>
            <ChevronRightIcon />
          </button>}
          {onOpenNotes && <button className="setup-option" type="button" disabled={saving} onClick={onOpenNotes}>
            <span className="setup-option-icon"><EditIcon /></span>
            <span className="setup-row-copy"><strong>打开备忘录</strong><small>可离线写笔记和查看密码箱</small></span>
            <ChevronRightIcon />
          </button>}
          {!!routeLog?.length && <RouteTimeline rows={routeLog} />}
          {hasMaintenance && <div className="setup-maintenance">
            <button className="setup-option" type="button" aria-expanded={maintenanceOpen} aria-controls={maintenanceId}
              onClick={() => setMaintenanceOpen(open => !open)}>
              <span className="setup-option-icon"><ShieldIcon /></span>
              <span className="setup-row-copy"><strong>本机数据</strong><small>管理连接信息和缓存</small></span>
              <ChevronDownIcon />
            </button>
            <DisclosurePanel id={maintenanceId} open={maintenanceOpen}>
              <div className="setup-maintenance-actions">
                {onFullRefresh && <button className="setup-data-action" type="button" disabled={saving}
                  aria-haspopup="dialog" onClick={() => setConfirmation('refresh')}>
                  <UpdateIcon /><span className="setup-row-copy"><strong>清空缓存并全量刷新</strong><small>保留连接信息，重新同步对话。</small></span>
                  <ChevronRightIcon />
                </button>}
                {onForget && <button className="setup-data-action" type="button" disabled={saving} aria-haspopup="dialog" onClick={() => setConfirmation('forget')}>
                  <TrashIcon /><span>清除本机连接信息</span><ChevronRightIcon />
                </button>}
                {onClearRemoteData && <button className="setup-data-action" type="button" data-danger disabled={saving} aria-haspopup="dialog"
                  onClick={() => setConfirmation('clear')}>
                  <TrashIcon /><span>清除本机远程数据</span><ChevronRightIcon />
                </button>}
                <p className="setup-security">{storageDescription()}</p>
              </div>
            </DisclosurePanel>
          </div>}
        </div>}
      </div>
      {showNotifications && <NotificationSettingsSheet paired={!!initialConfig} onClose={() => setShowNotifications(false)} />}
      {showPairing && <DevicePairingDialog onClose={() => setShowPairing(false)} onPaired={config => {
        setShowPairing(false);
        onSaved(config);
      }} />}
      {confirmation === 'refresh' && onFullRefresh && <ConfirmationDialog title="清空缓存并刷新？" icon={<UpdateIcon />}
        confirmLabel="清空并刷新" pendingLabel="正在刷新…" onConfirm={onFullRefresh} onClose={() => setConfirmation(undefined)}>
        <p>删除所有版本的本地任务缓存，再从电脑同步最新列表。连接地址和配对令牌会保留。</p>
      </ConfirmationDialog>}
      {confirmation === 'forget' && onForget && <ConfirmationDialog title="清除本机连接信息？" icon={<TrashIcon />} tone="danger"
        confirmLabel="清除连接" pendingLabel="正在清除…" onConfirm={onForget} onClose={() => setConfirmation(undefined)}>
        <p>移除这台手机的连接配置和对应草稿。历史对话缓存保留在本机。再次连接时需要重新填写地址和配对令牌。</p>
      </ConfirmationDialog>}
      {confirmation === 'clear' && onClearRemoteData && <ConfirmationDialog title="清除本机远程数据？" icon={<TrashIcon />} tone="danger"
        confirmLabel="清除远程数据" pendingLabel="正在清除…" onConfirm={async () => {
          setServerUrl(DEFAULT_SERVER_URL);
          setLocalUrl('');
          setBackupUrl('');
          setPairingToken('');
          setLanExpanded(false);
          setEmqxHost('');
          setEmqxPassword('');
          await onClearRemoteData();
        }} onClose={() => setConfirmation(undefined)}>
        <p>清除这部手机的连接配置、远程对话缓存、草稿和远程通知。电脑上的数据、已导出的文件和训练记录会保留。</p>
      </ConfirmationDialog>}
    </main>
  );
}
