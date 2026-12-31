import { registerPlugin } from '@capacitor/core';

export const nativeBrowser = registerPlugin<{
  open(): Promise<void>;
  openGitHubAuthorization(): Promise<void>;
  openCodexResets(): Promise<void>;
}>('AntigravityRemote');
