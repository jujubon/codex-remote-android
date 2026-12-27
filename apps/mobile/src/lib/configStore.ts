import { Capacitor, registerPlugin } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { parseMode, type Mode } from './routePolicy';


interface SecureTokenPluginApi {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

const SecureTokenPlugin = registerPlugin<SecureTokenPluginApi>('SecureToken');

// Open-source builds must never ship a maintainer-specific endpoint.
export const DEFAULT_SERVER_URL = '';

const SERVER_URL_KEY = 'codex.remote.server-url';
const LOCAL_URL_KEY = 'codex.remote.local-url';
const BACKUP_URL_KEY = 'codex.remote.backup-url';
const PAIRING_TOKEN_KEY = 'codex.remote.pairing-token';
const EMQX_KEY = 'codex.remote.emqx-v1';
const EMQX_REVISION = 'codex.remote.emqx-revision';
const ROUTING = 'codex.remote.routing';
export async function setRouteMode(value: Mode) {
  await Preferences.set({ key: ROUTING, value: parseMode(value) });
}

async function savedRouteMode(): Promise<Mode> {
  try {
    const { value } = await Preferences.get({ key: ROUTING });
    // The foreground and the Android notification service share this preference.
    if (value === 'mqtt') await setRouteMode('smart');
    return parseMode(value);
  } catch {
    // A failed optional preference migration must not block the paired connection.
    return 'smart';
  }
}

export interface RemoteConfig {
  serverUrl: string;
  localUrl?: string;
  backupUrl?: string;
  emqxHost?: string;
  routeMode?: Mode;
  pairingToken: string;
}

export function normalizeEmqxHost(input: string) {
  const host = input.trim().toLowerCase();
  if (!host) return undefined;
  if (!/^(?:[a-z0-9][a-z0-9-]{0,62}\.){1,6}emqxsl\.(cn|com)$/.test(host))
    throw new Error('请填写 EMQX Serverless 完整域名，无需协议或端口。');
  return host;
}

async function binding(token: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

async function savedEmqxHost(token: string) {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const value = (await SecureTokenPlugin.get({ key: EMQX_KEY })).value;
    if (!value || !(await Preferences.get({ key: EMQX_REVISION })).value) return;
    const saved = JSON.parse(value);
    if (saved.binding === await binding(token)) return normalizeEmqxHost(saved.host);
  } catch { /* Failure of an optional route cannot prevent primary sign-in. */ }
}

async function forgetEmqx() {
  try { localStorage.removeItem('rovedock.traffic'); } catch { /* Optional local estimate. */ }
  await Preferences.remove({ key: ROUTING });
  await Preferences.remove({ key: EMQX_REVISION });
  if (Capacitor.isNativePlatform()) await SecureTokenPlugin.remove({ key: EMQX_KEY });
}

export function normalizeBackupUrl(input: string): string | undefined {
  if (!input.trim()) return undefined;
  try {
    const url = new URL(input.trim());
    if (url.protocol === 'https:' && url.hostname && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash)
      return url.origin;
  } catch { /* Report the same validation error for malformed URLs. */ }
  throw new Error('备用远程地址需要是完整的 HTTPS 地址，例如 https://computer.example.ts.net:8443。');
}

export function normalizeLocalUrl(input: string): string | undefined {
  const normalized = normalizeServerUrl(input);
  if (!normalized) return undefined;
  const url = new URL(normalized);
  const parts = url.hostname.split('.').map(Number);
  const privateHost = parts.length === 4 && (
    parts[0] === 10 || (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31)
    || (parts[0] === 192 && parts[1] === 168)
  );
  if (!privateHost || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw new Error('局域网地址请填写电脑的私有 IPv4 地址和端口。');
  return url.origin;
}

export function normalizeServerUrl(input: string): string {
  let value = input.trim();
  if (!value) return '';
  if (!/^[a-z]+:\/\//i.test(value)) value = `http://${value}`;
  return value.replace(/\/+$/, '');
}

function isAllowedCleartextHost(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '10.0.2.2' || hostname === '[::1]') return true;
  const parts = hostname.split('.').map(Number);
  if (parts.length !== 4 || !parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) return false;
  const [first, second] = parts;
  return first === 10
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || (first === 100 && second >= 64 && second <= 127);
}

export function toWebSocketUrl(serverUrl: string): string {
  const normalized = normalizeServerUrl(serverUrl);
  const url = new URL(normalized);
  url.protocol = url.protocol === 'https:' ? 'wss:' : url.protocol === 'http:' ? 'ws:' : url.protocol;
  if (!/^wss?:$/.test(url.protocol)) throw new Error('服务器地址必须使用 http、https、ws 或 wss');
  if (url.protocol === 'ws:' && !isAllowedCleartextHost(url.hostname)) {
    throw new Error('明文 ws:// 只允许 localhost、Android 模拟器、RFC1918 私有局域网或 Tailscale 100.64.0.0/10 地址；其他地址必须使用 https/wss');
  }
  url.pathname = '/ws';
  url.search = '';
  url.hash = '';
  return url.toString();
}

async function getSecureToken(): Promise<string> {
  if (!Capacitor.isNativePlatform()) return window.localStorage.getItem(PAIRING_TOKEN_KEY) ?? '';
  try {
    const result = await SecureTokenPlugin.get({ key: PAIRING_TOKEN_KEY });
    return result.value ?? '';
  } catch {
    return '';
  }
}

export async function loadRemoteConfig(): Promise<RemoteConfig | null> {
  const [{ value: serverUrl }, { value: localUrl }, { value: backupUrl }, pairingToken] = await Promise.all([
    Preferences.get({ key: SERVER_URL_KEY }),
    Preferences.get({ key: LOCAL_URL_KEY }),
    Preferences.get({ key: BACKUP_URL_KEY }),
    getSecureToken(),
  ]);
  if (!serverUrl || !pairingToken) return null;
  let backup: string | undefined;
  try { backup = normalizeBackupUrl(backupUrl ?? ''); } catch { /* An invalid optional route must not block the main entry. */ }
  const emqxHost = await savedEmqxHost(pairingToken);
  return { serverUrl, localUrl: localUrl ?? undefined, backupUrl: backup, pairingToken, emqxHost,
    routeMode: emqxHost ? await savedRouteMode() : undefined };
}

export async function saveRemoteConfig(config: RemoteConfig, emqxPassword = ''): Promise<RemoteConfig> {
  const serverUrl = normalizeServerUrl(config.serverUrl);
  toWebSocketUrl(serverUrl);
  const localUrl = normalizeLocalUrl(config.localUrl ?? '');
  const backupUrl = normalizeBackupUrl(config.backupUrl ?? '');
  if (backupUrl && toWebSocketUrl(backupUrl) === toWebSocketUrl(serverUrl))
    throw new Error('备用远程地址需要使用不同的入口。');
  if (localUrl && !['https:', 'wss:'].includes(new URL(serverUrl).protocol)) {
    throw new Error('使用自动切换时，请把固定 HTTPS 域名填在服务器地址。');
  }
  const pairingToken = config.pairingToken.trim();
  if (!pairingToken) throw new Error('请输入配对令牌');

  const emqxHost = normalizeEmqxHost(config.emqxHost ?? '');
  if (emqxHost) {
    if (!Capacitor.isPluginAvailable('Emqx')) throw new Error('请在新版 Android 客户端配置 EMQX。');
    if (emqxPassword) {
      const value = JSON.stringify({ host: emqxHost, password: emqxPassword, binding: await binding(pairingToken) });
      await SecureTokenPlugin.set({ key: EMQX_KEY, value });
      await Preferences.set({ key: EMQX_REVISION, value: String(Date.now()) });
    } else if (emqxHost !== await savedEmqxHost(pairingToken)) {
      throw new Error('首次启用或更换域名、配对令牌时，请输入 rovedock-mobile 密码。');
    }
    await setRouteMode(config.routeMode ?? 'smart');
  } else await forgetEmqx();

  await Preferences.set({ key: SERVER_URL_KEY, value: serverUrl });
  if (localUrl) await Preferences.set({ key: LOCAL_URL_KEY, value: localUrl });
  else await Preferences.remove({ key: LOCAL_URL_KEY });
  if (backupUrl) await Preferences.set({ key: BACKUP_URL_KEY, value: backupUrl });
  else await Preferences.remove({ key: BACKUP_URL_KEY });
  if (Capacitor.isNativePlatform()) {
    await SecureTokenPlugin.set({ key: PAIRING_TOKEN_KEY, value: pairingToken });
  } else {
    window.localStorage.setItem(PAIRING_TOKEN_KEY, pairingToken);
  }
  return { serverUrl, localUrl, backupUrl, pairingToken, emqxHost, routeMode: emqxHost ? parseMode(config.routeMode) : undefined };
}

export async function clearRemoteConfig(): Promise<void> {
  // Always proceed with clearing the primary credential even if the optional entry fails.
  const cleanup = forgetEmqx().then(() => true, () => false);
  await Preferences.remove({ key: SERVER_URL_KEY });
  await Preferences.remove({ key: LOCAL_URL_KEY });
  await Preferences.remove({ key: BACKUP_URL_KEY });
  if (Capacitor.isNativePlatform()) {
    try {
      await SecureTokenPlugin.remove({ key: PAIRING_TOKEN_KEY });
    } catch {
      // Missing secure-storage entries are safe to ignore.
    }
  } else {
    window.localStorage.removeItem(PAIRING_TOKEN_KEY);
  }
  if (!await cleanup) throw new Error('未能完整清除 EMQX 设置，请重试。');
}

export function storageDescription(): string {
  return Capacitor.isNativePlatform()
    ? '服务器地址保存在 Preferences；令牌由本应用的 Android Keystore AES-GCM 存储保存；应用备份已关闭。'
    : '浏览器预览模式不具备系统级安全存储，仅用于界面调试。';
}
