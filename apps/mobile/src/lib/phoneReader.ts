import { Capacitor, registerPlugin } from '@capacitor/core';

export type ReaderState = { state: 'idle' | 'connecting' | 'sharing'; detail?: string; controlAvailable?: boolean };
export type ReadingApp = { id: string; name: string };

export const reader = registerPlugin<{
  start(options: { address: string; target?: string }): Promise<void>;
  state(): Promise<ReaderState>;
  stop(): Promise<void>;
  readingTargets(): Promise<{ apps: ReadingApp[] }>;
  openControlSettings(): Promise<void>;
}>('CrossNetworkReader');

export async function stopCrossNetworkReader() {
  if (Capacitor.getPlatform() === 'android') await reader.stop().catch(() => undefined);
}
