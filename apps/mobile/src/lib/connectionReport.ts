import type { CodexCompatibility } from '../types/protocol';

function version(value?: string) {
  return typeof value === 'string' && /^\d{1,6}(?:\.\d{1,6}){1,3}(?:-(?:alpha|beta|rc)\.?\d{0,5})?$/.test(value)
    ? value : undefined;
}

function known(value: unknown, ...allowed: string[]) {
  return typeof value === 'string' && allowed.includes(value) ? value : undefined;
}

const flag = (value: unknown) => typeof value === 'boolean' ? value : undefined;

// Treat even typed replies as untrusted. Never serialize the connection object,
// raw logs, URLs, errors, account labels or arbitrary strings supplied by a host.
export function connectionReport(status: CodexCompatibility, host?: string, mobile?: string) {
  const info = status.diagnostics;
  const tools = info?.nativeTools;
  const launcher = info?.launcher;
  return JSON.stringify({
    format: 'RoveDock-Connection-1',
    host: version(host), mobile: version(mobile), desktop: version(status.desktopVersion), cli: version(status.cliVersion),
    appServer: known(status.appServer, 'ready', 'offline'),
    readCheck: known(status.readCheck, 'checking', 'passed', 'failed'),
    desktopReadMode: known(status.desktopReadMode, 'standby', 'native', 'history', 'unavailable'),
    desktopIpc: known(status.desktopIpc, 'ready', 'offline', 'disabled', 'incompatible'),
    desktopIpcIssue: known(status.desktopIpcIssue, 'missing', 'denied', 'timeout', 'disconnected'),
    streamVersion: typeof status.streamVersion === 'number' && Number.isInteger(status.streamVersion)
      && status.streamVersion >= 0 && status.streamVersion <= 65535 ? status.streamVersion : undefined,
    sharedControl: known(info?.sharedControl, 'available', 'unavailable', 'unknown'),
    sharedReconnect: known(info?.sharedReconnect, 'supported', 'legacy'),
    nativeTools: tools ? { send: flag(tools.send), create: flag(tools.create), open: flag(tools.open) } : undefined,
    cockpit: launcher ? { shortcut: flag(launcher.shortcut), cli: flag(launcher.cli), newerDesktop: flag(launcher.newerDesktop) } : undefined,
    loginPending: flag(info?.loginPending),
    archive: known(info?.archiveCheck?.state, 'ok', 'unavailable'),
  }, null, 2);
}
