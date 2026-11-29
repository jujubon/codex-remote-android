import { ConfirmationDialog } from './ConfirmationDialog';
import { DevicePairingDialog } from './DevicePairingDialog';
import { useState, type FormEvent } from 'react';
import { DEFAULT_SERVER_URL, normalizeServerUrl, saveRemoteConfig, storageDescription, type RemoteConfig } from '../lib/configStore';
import { EyeIcon, ShieldIcon, TrashIcon, UpdateIcon } from './Icons';

interface SetupScreenProps {
  initialConfig?: RemoteConfig | null;
  onSaved: (config: RemoteConfig) => void;
  onCancel?: () => void;
  onOpenTraining?: () => void;
  onForget?: () => Promise<void>;
  onClearRemoteData?: () => Promise<void>;
  onFullRefresh?: () => Promise<void>;
}

export function SetupScreen({ initialConfig, onSaved, onCancel, onOpenTraining, onForget, onFullRefresh, onClearRemoteData }: SetupScreenProps) {
  const [serverUrl, setServerUrl] = useState(initialConfig?.serverUrl ?? DEFAULT_SERVER_URL);
  const [localUrl, setLocalUrl] = useState(initialConfig?.localUrl ?? '');
  const [pairingToken, setPairingToken] = useState(initialConfig?.pairingToken ?? '');
  const [showToken, setShowToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<'refresh' | 'forget' | 'clear'>();
  const [showPairing, setShowPairing] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const saved = await saveRemoteConfig({
        serverUrl: normalizeServerUrl(serverUrl),
        localUrl,
        pairingToken,
      });
      onSaved(saved);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '配置保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="setup-screen">
      <section className="setup-card">
        <header className="setup-brand">
          <img src="/logo.svg?v=4" alt="" className="product-logo" />
          <div>
            <strong>Codex Remote</strong>
            <span>Android 客户端</span>
          </div>
        </header>

        <div className="setup-heading">
          <p className="eyebrow">连接设置</p>
          <h1>连接电脑</h1>
          <p className="setup-intro">扫描电脑显示的配对码，或手动填写地址和令牌。</p>
        </div>

        <button className="primary-button setup-pairing-button" type="button" aria-haspopup="dialog"
          disabled={saving} onClick={() => setShowPairing(true)}>扫码配对</button>
        <form onSubmit={handleSubmit} className="setup-form">
          <label>
            <span>服务器地址</span>
            <input
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
              placeholder="https://codex.example.com"
              autoCapitalize="none"
              autoCorrect="off"
              inputMode="url"
              enterKeyHint="next"
              required
            />
            <small>同网可使用可信局域网地址。跨网请输入 HTTPS/WSS 地址。</small>
          </label>

          <label>
            <span>手动局域网地址（可选）</span>
            <input value={localUrl} onChange={event => setLocalUrl(event.target.value)}
              placeholder="http://192.168.0.103:18788" inputMode="url" enterKeyHint="next" autoCapitalize="none" autoCorrect="off" />
            <small>电脑启用可信局域网后，手机会自动发现已配对的电脑。也可在这里填写手动地址。</small>
          </label>

          <label>
            <span>配对令牌</span>
            <div className="secret-input">
              <input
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
          </label>

          {error && <div className="form-error">{error}</div>}

          <div className="setup-actions">
            {onCancel && <button className="secondary-button" type="button" onClick={onCancel}>取消</button>}
            <button className="primary-button setup-submit" type="submit" disabled={saving}>
              {saving ? '正在保存…' : '保存并连接'}
            </button>
          </div>
          {onOpenTraining && <button className="secondary-button" type="button" disabled={saving} onClick={onOpenTraining}>先使用训练记录</button>}
          {onFullRefresh && (
            <div className="cache-refresh-action">
              <button
                className="secondary-button"
                type="button"
                disabled={saving}
                aria-haspopup="dialog"
                onClick={() => setConfirmation('refresh')}
              >
                清空缓存并全量刷新
              </button>
              <small>删除所有版本的本地任务缓存，保留连接信息，并重新下载任务索引和当前会话。</small>
            </div>
          )}
          {onForget && (
            <button className="danger-text-button" type="button" aria-haspopup="dialog" onClick={() => setConfirmation('forget')}>清除本机连接信息</button>
          )}
          {onClearRemoteData && <button className="danger-text-button" type="button" aria-haspopup="dialog"
            onClick={() => setConfirmation('clear')}>清除本机远程数据</button>}
        </form>

        <div className="security-note">
          <ShieldIcon />
          <p>{storageDescription()}</p>
        </div>
      </section>
      {showPairing && <DevicePairingDialog onClose={() => setShowPairing(false)} onPaired={config => {
        setShowPairing(false);
        onSaved(config);
      }} />}
      {confirmation === 'refresh' && onFullRefresh && <ConfirmationDialog title="清空缓存并刷新？" icon={<UpdateIcon />}
        confirmLabel="清空并刷新" pendingLabel="正在刷新…" onConfirm={onFullRefresh} onClose={() => setConfirmation(undefined)}>
        <p>清空这部手机的任务缓存，再从电脑同步最新列表。连接地址和配对令牌会保留。</p>
      </ConfirmationDialog>}
      {confirmation === 'forget' && onForget && <ConfirmationDialog title="清除本机连接信息？" icon={<TrashIcon />} tone="danger"
        confirmLabel="清除连接" pendingLabel="正在清除…" onConfirm={onForget} onClose={() => setConfirmation(undefined)}>
        <p>移除这台手机的连接配置和对应草稿。历史对话缓存保留在本机。再次连接时需要重新填写地址和配对令牌。</p>
      </ConfirmationDialog>}
      {confirmation === 'clear' && onClearRemoteData && <ConfirmationDialog title="清除本机远程数据？" icon={<TrashIcon />} tone="danger"
        confirmLabel="清除远程数据" pendingLabel="正在清除…" onConfirm={async () => {
          setServerUrl(DEFAULT_SERVER_URL);
          setLocalUrl('');
          setPairingToken('');
          await onClearRemoteData();
        }} onClose={() => setConfirmation(undefined)}>
        <p>清除这部手机的连接配置、远程对话缓存、草稿和远程通知。电脑上的数据、已导出的文件和训练记录会保留。</p>
      </ConfirmationDialog>}
    </main>
  );
}
