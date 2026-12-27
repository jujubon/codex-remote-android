import { useMailDraft } from '../hooks/useMailDraft';
import { useLayoutEffect, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest, writePhoneClipboard } from '../lib/deviceTools';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ClipboardIcon } from './Icons';

const providers = {
  auto: 'Antigravity，必要时切换到 Copilot',
  antigravity: 'Antigravity',
  copilot: 'GitHub Copilot',
  ollama: '电脑上的本地 Ollama',
} as const;

export function MailReplyDraft({ mail, endpoint, connected, onDirty, scope, identity }: {
  scope?: string; identity?: string;
  onDirty?: (dirty: boolean) => void;
  mail: { id: string; subject: string; body: string; provider?: keyof typeof providers | 'off' };
  endpoint: RemoteConfig; connected: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const { text: reply, edit: setReply, saved, state: draftState, ready } = useMailDraft(scope, identity);
  const [discard, ask] = useState(false);
  const [copied, setCopied] = useState<string>();
  const [status, setStatus] = useState('');
  const provider = mail.provider;
  const dirty = Boolean(reply?.trim()) && reply !== copied && reply !== saved;
  useLayoutEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  if (!ready) return <small role="status">正在核对本机邮件草稿…</small>;

  return <section className="mail-reply-draft" aria-label="回复草稿">
    {reply === undefined ? <>
      <button className="dock-link" type="button" onClick={() => setReply('')}>自己写回复</button>
      {provider && provider !== 'off' && <button className="secondary-button" type="button" disabled={!connected}
        onClick={() => setConfirming(true)}>用助手起草回复</button>}
    </> : <>
      <label className="assistant-model-field"><span>回复草稿</span>
        <textarea rows={6} value={reply} onChange={event => { setReply(event.target.value); setStatus(''); }} />
      </label>
      <button type="button" className="primary-button" disabled={!reply.trim()} onClick={async () => {
        try { await writePhoneClipboard(reply); setCopied(reply); setStatus('草稿已复制。'); } catch {
          setStatus('暂时无法复制，可以选中文字手动复制。');
        }
      }}>复制草稿</button>
      <button type="button" className="dock-link" onClick={() => ask(true)}>丢弃草稿</button>
    </>}
    {discard && <ConfirmationDialog title="丢弃这封邮件的回复草稿？" confirmLabel="丢弃草稿" icon={<ClipboardIcon />}
      onClose={() => ask(false)} onConfirm={async () => { setReply(undefined); setCopied(undefined); setStatus(''); }}>
      <p>只清除本机回复文字，原邮件会保留。</p>
    </ConfirmationDialog>}
    {draftState && <small className="utility-muted" role="status">{draftState}</small>}
    {status && <p className="utility-muted" role="status">{status}</p>}
    {confirming && provider && provider !== 'off' && <ConfirmationDialog title="用助手起草邮件回复？" icon={<ClipboardIcon />} confirmLabel="确认生成"
      pendingLabel="正在起草…" disabled={!connected} onClose={() => setConfirming(false)} onConfirm={async () => {
        const result = await deviceRequest<{ reply: string }>(endpoint, `mail/${mail.id}/reply-draft`, { provider, confirmed: true });
        if (!result.reply?.trim()) throw new Error('助手没有返回草稿。');
        setReply(result.reply);
      }}>
      <p>以下内容会交给 {providers[provider]}。生成后可以修改和复制草稿，邮件由你在邮箱中发送。</p>
      <details className="mail-reply-source"><summary>查看将提交的标题和正文</summary>
        <strong>{mail.subject.slice(0, 300)}</strong>
        <p>{mail.body.slice(0, 6000)}</p>
      </details>
      {mail.body.length > 6000 && <p>正文较长，使用前 6000 个字符。</p>}
    </ConfirmationDialog>}
  </section>;
}
