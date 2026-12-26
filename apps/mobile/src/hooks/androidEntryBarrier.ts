import { hasSheetGuard, requestSheetClose } from '../lib/sheetClose';

// An external navigation may unmount the entire current screen. Only auto-close
// plain sheets. The user must dismiss the full stack above an active editor.
export class AndroidEntryBarrier {
  private observer?: MutationObserver;
  private protectedStack = false;
  private frame = 0;
  private waitingForExit = false;
  private closed = new Set<HTMLDialogElement>();
  private resume?: () => void;

  allow(resume: () => void) {
    if (typeof document === 'undefined') return true;
    this.resume = resume;
    if (this.waitingForExit || this.frame) return false;
    const dialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'));
    const editingPage = Boolean(document.querySelector('[data-entry-draft="true"]'));
    if (!document.hidden && !dialogs.length && !editingPage) {
      this.dispose();
      return true;
    }
    if (!this.observer) {
      this.observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'attributes' && record.attributeName === 'open' &&
            record.target instanceof HTMLDialogElement && !record.target.open) this.closed.add(record.target);
        }
        // Ignore unrelated text updates and list re-renders.
        if (records.some(r => r.type === 'attributes' || Array.from(r.removedNodes).some(n =>
          n instanceof Element && (n.matches('dialog,[data-entry-draft]') || n.querySelector('dialog,[data-entry-draft]'))))) this.schedule();
      });
      this.observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'data-confirming', 'data-entry-draft'], childList: true });
      document.addEventListener('visibilitychange', this.schedule);
    }
    if (document.hidden || this.protectedStack || editingPage) return false;
    if (dialogs.some(d => d.hasAttribute('data-confirming'))) return false;
    if (dialogs.some(hasSheetGuard)) {
      this.protectedStack = true;
      // Never raise a discard prompt above a camera, another decision or a
      // nested editor. Let its owner close the stack in the original order.
      if (dialogs.length === 1) requestSheetClose(dialogs[0]);
    } else {
      const top = document.activeElement?.closest<HTMLDialogElement>('dialog[open]') ?? dialogs.at(-1);
      if (top) {
        requestSheetClose(top);
        this.schedule();
      }
    }
    return false;
  }

  private schedule = () => {
    if (this.frame || this.waitingForExit) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const exiting = Array.from(this.closed).flatMap(node => node.getAnimations?.() ?? [])
        .filter(animation => animation.playState === 'running');
      this.closed.clear();
      if (!exiting.length) { this.resume?.(); return; }
      this.waitingForExit = true;
      void Promise.allSettled(exiting.map(animation => animation.finished)).then(() => {
        this.waitingForExit = false;
        if (this.resume) this.schedule();
      });
    });
  };

  dispose() {
    this.observer?.disconnect();
    this.observer = undefined;
    this.resume = undefined;
    this.protectedStack = false;
    this.closed.clear();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    document.removeEventListener('visibilitychange', this.schedule);
  }
}
