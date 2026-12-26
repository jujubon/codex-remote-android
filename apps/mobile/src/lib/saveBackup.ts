import { Capacitor, registerPlugin } from '@capacitor/core';

const nativeBackup = registerPlugin<{ save(options: { name: string; data: string }): Promise<{ saved: boolean }> }>('TrainingBackup');

export async function saveBackup(name: string, data: string) {
  if (Capacitor.getPlatform() === 'android') return (await nativeBackup.save({ name, data })).saved;
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  // Browsers do not acknowledge file writes. The download may be blocked or cancelled.
  return 'requested' as const;
}
