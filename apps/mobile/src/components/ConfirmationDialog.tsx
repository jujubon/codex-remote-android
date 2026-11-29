import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { afterDialogClose } from '../lib/dialogMotion';

export function ConfirmationDialog({ title, icon, children, confirmLabel, pendingLabel = '正在处理…',
  tone = 'normal', disabled = false, onConfirm, onClose }: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
  confirmLabel: string;
  pendingLabel?: string;
  tone?: 'normal' | 'danger';
  disabled?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const titleId = useId();
  const detailId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  async function confirm() {
    if (disabled || submitting.current || !dialog.current?.open) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      await onConfirm();
      dialog.current?.close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作未完成，请重试。');
      submitting.current = false;
      setPending(false);
    }
  }

  return createPortal(<dialog ref={dialog} className="session-dialog startup-update-dialog confirmation-dialog" data-tone={tone}
    aria-labelledby={titleId} aria-describedby={detailId} data-confirming={pending || undefined}
    onCancel={event => { if (submitting.current) event.preventDefault(); }}
    onClose={event => afterDialogClose(event, onClose)}>
    <div className="startup-update-sheet">
      <span className="startup-update-icon" aria-hidden="true">{icon}</span>
      <h2 id={titleId}>{title}</h2>
      <div id={detailId} className="confirmation-copy">{children}</div>
      {error && <p className="confirmation-error" role="alert">{error}</p>}
      <div className="startup-update-buttons">
        <button type="button" className="secondary-button" autoFocus disabled={pending} onClick={() => dialog.current?.close()}>取消</button>
        <button type="button" className={tone === 'danger' ? 'swipe-delete-confirm' : 'primary-button'}
          disabled={disabled || pending} onClick={() => void confirm()}>
          {pending && <span className="confirmation-spinner" aria-hidden="true" />}
          {pending ? pendingLabel : confirmLabel}
        </button>
      </div>
      <span className="confirmation-progress" role="status">{pending ? pendingLabel : ''}</span>
    </div>
  </dialog>, document.body);
}
