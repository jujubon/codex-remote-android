import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type DefaultNetwork = { id: string; cellular: boolean };

export const defaultNetwork = registerPlugin<{
  getCurrent(): Promise<DefaultNetwork>;
  addListener(event: 'changed', listener: (network: DefaultNetwork) => void): Promise<PluginListenerHandle>;
}>('DefaultNetwork');
