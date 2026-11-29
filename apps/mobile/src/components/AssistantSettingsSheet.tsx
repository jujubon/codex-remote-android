import type { ReactNode, RefObject } from 'react';
import { afterDialogClose } from '../lib/dialogMotion';
import { CloseIcon } from './Icons';
import { SheetGrip } from './SheetGrip';

export function AssistantSettingsSheet({ dialogRef, titleId, title, closeLabel, onClosed, children, className, footer, locked = false }: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  titleId: string;
  title: string;
  closeLabel: string;
  onClosed: () => void;
  children: ReactNode;
  className?: string;
  footer?: ReactNode;
  locked?: boolean;
}) {
  return <dialog className={['session-dialog assistant-sheet', className].filter(Boolean).join(' ')} ref={dialogRef}
    data-draggable-sheet data-confirming={locked || undefined} aria-labelledby={titleId}
    onClose={event => afterDialogClose(event, onClosed)}
    onCancel={event => { if (locked) event.preventDefault(); }}
    onClick={event => { if (!locked && event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="assistant-sheet-frame">
      <SheetGrip dialogRef={dialogRef} locked={locked} />
      <header className="sheet-title-row assistant-sheet-header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="nav-icon-button assistant-sheet-close" aria-label={closeLabel} disabled={locked}
          onClick={() => dialogRef.current?.close()}><CloseIcon aria-hidden="true" /></button>
      </header>
      <div className="assistant-sheet-body">{children}</div>
      {footer}
    </div>
  </dialog>;
}
