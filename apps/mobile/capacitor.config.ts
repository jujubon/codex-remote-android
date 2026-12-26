import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'dev.codexmobile.companion',
  appName: 'RoveDock',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
    zoomEnabled: false,
    backgroundColor: '#f7f6fa',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'css',
      style: 'LIGHT',
    },
  },
};

export default config;
