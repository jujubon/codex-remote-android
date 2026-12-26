// Only user-initiated dismissal is guarded. A successful save still calls close().
const guards = new WeakMap<HTMLDialogElement, () => boolean>();

export function guardSheetClose(dialog: HTMLDialogElement, allow: () => boolean) {
  guards.set(dialog, allow);
  return () => { if (guards.get(dialog) === allow) guards.delete(dialog); };
}

export function hasSheetGuard(dialog: HTMLDialogElement) {
  return guards.has(dialog);
}

export function canDismissSheet(dialog: HTMLDialogElement) {
  return dialog.open && !dialog.hasAttribute('data-confirming') && (guards.get(dialog)?.() ?? true);
}

export function requestSheetClose(dialog: HTMLDialogElement | null) {
  if (dialog && canDismissSheet(dialog)) dialog.close();
}
