import { useLayoutEffect, useRef, useState } from 'react';

// A variable-length first page determines the sheet height. Wait briefly
// before opening, and cancel a pending handoff if the user starts another
// action. Once open, updates never dismiss or reopen the sheet.
export function useContentSheet(reading: boolean, openOnMount = false) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<'closed' | 'requested' | 'open'>(openOnMount ? 'requested' : 'closed');
  useLayoutEffect(() => {
    const node = dialog.current;
    if (state !== 'requested') return;
    if (!node) { setState('closed'); return; }
    if (node.open) { setState('open'); return; }
    const open = () => {
      if (document.hidden || !node.isConnected || document.querySelector('dialog[open]')) {
        setState('closed');
        return;
      }
      node.showModal();
      setState('open');
    };
    if (!reading) { open(); return; }
    const cancel = () => setState('closed');
    const timer = window.setTimeout(open, 750);
    document.addEventListener('pointerdown', cancel, true);
    document.addEventListener('keydown', cancel, true);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', cancel, true);
      document.removeEventListener('keydown', cancel, true);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [reading, state]);
  return {
    dialog, visible: state !== 'closed', waiting: state === 'requested' && reading,
    request: () => setState('requested'), close: () => setState('closed'),
  };
}
