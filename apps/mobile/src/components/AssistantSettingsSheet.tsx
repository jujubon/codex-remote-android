import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import { afterDialogClose } from '../lib/dialogMotion';
import { canDismissSheet, guardSheetClose, requestSheetClose } from '../lib/sheetClose';
import { CloseIcon, TrashIcon } from './Icons';
import { ConfirmationDialog } from './ConfirmationDialog';
import { SheetGrip } from './SheetGrip';

export function AssistantSettingsSheet({ dialogRef, titleId, title, closeLabel, onClosed, children, className, footer, locked = false, dirty = false }: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  titleId: string;
  title: string;
  closeLabel: string;
  onClosed: () => void;
  children: ReactNode;
  className?: string;
  footer?: ReactNode;
  locked?: boolean;
  dirty?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !dirty) return;
    return guardSheetClose(dialog, () => { setConfirming(true); return false; });
  }, [dialogRef, dirty]);

  return <><dialog className={['session-dialog assistant-sheet', className].filter(Boolean).join(' ')} ref={dialogRef}
    data-draggable-sheet data-confirming={locked || undefined} aria-labelledby={titleId}
    onClose={event => afterDialogClose(event, onClosed)}
    onCancel={event => { if (event.target === event.currentTarget && !canDismissSheet(event.currentTarget)) event.preventDefault(); }}
    onClick={event => { if (event.target === event.currentTarget) requestSheetClose(event.currentTarget); }}>
    <div className="assistant-sheet-frame">
      <SheetGrip dialogRef={dialogRef} locked={locked} />
      <header className="sheet-title-row assistant-sheet-header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="nav-icon-button assistant-sheet-close" aria-label={closeLabel} disabled={locked}
          onClick={() => requestSheetClose(dialogRef.current)}><CloseIcon aria-hidden="true" /></button>
      </header>
      <div className="assistant-sheet-body">{children}</div>
      {footer}
    </div>
  </dialog>
  {confirming && <ConfirmationDialog title="放弃未保存的更改？" icon={<TrashIcon />} tone="danger"
    confirmLabel="放弃更改" pendingLabel="正在关闭…" disabled={locked}
    onClose={() => setConfirming(false)} onConfirm={() => dialogRef.current?.close()}>
    <p>关闭后，本次更改会丢失。选择取消可继续编辑。</p>
  </ConfirmationDialog>}</>;
}
