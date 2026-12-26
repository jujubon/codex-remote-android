import { Capacitor, registerPlugin } from '@capacitor/core';

type Action = 'copy' | 'send' | 'switch' | 'connection';
const native = registerPlugin<{ success(options: { action: Action }): Promise<void> }>('InteractionFeedback');
const duration = { copy: 8, send: 10, switch: 14, connection: 8 } as const;

export function interactionFeedback(action: Action) {
  try {
    if (typeof document === 'undefined' || document.hidden) return;
    const raw = localStorage.getItem('rovedock.appearance.v2');
    if (raw && JSON.parse(raw)?.haptics === false) return;
    if (Capacitor.isNativePlatform()) {
      if (Capacitor.isPluginAvailable('InteractionFeedback')) void native.success({ action }).catch(() => {});
      return;
    }
    navigator.vibrate?.(duration[action]);
  } catch {
    // Optional feedback must never change delivery, clipboard or account-switch outcomes.
  }
}
