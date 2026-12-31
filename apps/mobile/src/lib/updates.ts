import { Capacitor, CapacitorHttp, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

const repository = 'jujubon/codex-remote-android';
export const releasePage = `https://github.com/${repository}/releases/latest`;
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export interface RemoteRelease {
  version: string;
  minimumHost?: string;
  android?: string;
  androidSha256?: string;
  androidBytes?: number;
  windows?: string;
  url: string;
}

export interface StartupUpdate {
  release: RemoteRelease;
  phone: boolean;
  host: boolean;
}

type PhoneInstallResult = { state: 'permission' | 'installer' | 'inProgress' | 'cancelled' };

export const CompanionUpdate = registerPlugin<{
  install(options: { version: string; sha256: string; bytes?: number }): Promise<PhoneInstallResult>;
  cancel(options: { attemptId: string }): Promise<{ cancelled: boolean }>;
  getProgress(): Promise<PhoneUpdateProgress | { stage: 'idle'; attemptId?: string }>;
  addListener(eventName: 'downloadProgress', listener: (progress: PhoneUpdateProgress | { stage: 'idle'; attemptId?: string }) => void): Promise<PluginListenerHandle>;
}>('CompanionUpdate');

let phoneInstall: Promise<PhoneInstallResult> | undefined;

export function installPhoneRelease(version: string, sha256: string, bytes?: number): Promise<PhoneInstallResult> {
  phoneInstall ??= CompanionUpdate.install({ version, sha256, bytes }).finally(() => { phoneInstall = undefined; });
  return phoneInstall;
}

export interface DownloadBytes {
  downloadedBytes?: number;
  totalBytes?: number;
}

export interface PhoneUpdateProgress extends DownloadBytes {
  attemptId: string;
  version: string;
  stage: 'preparing' | 'downloading' | 'verifying';
}

export interface HostUpdate extends DownloadBytes {
  attemptId?: string;
  version: string;
  failure?: 'metadata' | 'download' | 'integrity' | 'extract' | 'activation';
  stage: 'pending' | 'downloading' | 'switching' | 'completed' | 'failed' | 'cancelled';
}

// An old welcome packet (or an unrelated newer version) cannot confirm
// activation. This matters especially when the requested version is lower.
export function hostActivationConfirmed(connected: boolean, current: string, target: string) {
  return connected && versionPattern.test(target) && current === target;
}

export function verifiedRollbackTarget(host: string, offered: unknown) {
  if (host === '2.23.0' && offered === '2.22.5') return '2.22.5';
  if (host === '2.22.5' && offered === '2.22.4') return '2.22.4';
  if (host === '2.22.4' && offered === '2.22.3') return '2.22.3';
  if (host === '2.22.3' && offered === '2.22.2') return '2.22.2';
  if (host === '2.22.2' && offered === '2.22.1') return '2.22.1';
  if (host === '2.22.1' && offered === '2.22.0') return '2.22.0';
  if (host === '2.22.0' && offered === '2.21.0') return '2.21.0';
  if (host === '2.21.0' && offered === '2.20.0') return '2.20.0';
  if (host === '2.20.0' && offered === '2.19.0') return '2.19.0';
  if (host === '2.19.0' && offered === '2.18.0') return '2.18.0';
  return host === '2.18.0' && offered === '2.17.0' ? '2.17.0' : undefined;
}

export function cancellableAttempt(update?: HostUpdate | PhoneUpdateProgress): string | undefined {
  if (!update?.attemptId || !['pending', 'downloading', 'preparing', 'verifying'].includes(update.stage)) return;
  return update.attemptId;
}

export function applyPhoneProgress(previous: PhoneUpdateProgress | undefined, next: PhoneUpdateProgress | { stage: 'idle'; attemptId?: string }) {
  if (next.stage !== 'idle') return next;
  return next.attemptId && next.attemptId !== previous?.attemptId ? previous : undefined;
}

export function hostUpdateRunning(update?: HostUpdate): boolean {
  return Boolean(update && ['pending', 'downloading', 'switching'].includes(update.stage));
}

export function compareReleaseVersions(current: string, expected: string): number | undefined {
  if (!versionPattern.test(current) || !versionPattern.test(expected)) return;
  const left = current.split('.').map(Number);
  const right = expected.split('.').map(Number);
  return left[0]! - right[0]! || left[1]! - right[1]! || left[2]! - right[2]!;
}

export async function checkLatestRelease(): Promise<RemoteRelease> {
  try {
    return await readRelease('https://api.github.com/repos/' + repository + '/releases/latest', false);
  } catch {
    // A public release asset is still accessible when the anonymous API quota is exhausted.
    return readRelease(releasePage + '/download/RoveDock-release.json', true);
  }
}

async function readRelease(url: string, fallback: boolean): Promise<RemoteRelease> {
  let status: number;
  let data: unknown;
  if (Capacitor.isNativePlatform()) {
    const response = await CapacitorHttp.get({ url, connectTimeout: 8000, readTimeout: 8000, responseType: 'json', disableRedirects: !fallback });
    ({ status, data } = response);
  } else {
    const response = await fetch(url, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    status = response.status;
    data = await response.json();
  }
  const release = data as { draft?: boolean; prerelease?: boolean; tag_name?: unknown; body?: unknown; assets?: { name?: string; state?: string; digest?: unknown; size?: unknown }[] } | null;
  const tag = release?.tag_name;
  if (status !== 200 || release?.draft || release?.prerelease || typeof tag !== 'string' || !tag.startsWith('v') || !versionPattern.test(tag.slice(1))) {
    throw new Error('暂时无法读取 GitHub 发布版本。');
  }
  const version = tag.slice(1);
  const android = `Codex-Remote-${version}.apk`;
  const windows = `Codex-Remote-Windows-${version}.zip`;
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const asset = (name: string) => assets.find(asset => asset?.name === name && asset.state === 'uploaded');
  const download = (name: string) => asset(name)
    ? `https://github.com/${repository}/releases/download/${tag}/${name}` : undefined;
  const digest = asset(android)?.digest;
  const size = asset(android)?.size;
  const androidBytes = typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= 100 * 1024 * 1024 ? size : undefined;
  const androidSha256 = typeof digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(digest) ? digest.slice(7).toLowerCase() : undefined;
  if (fallback && (!androidSha256 || !androidBytes || !asset(windows))) throw new Error('发布清单不完整，请稍后重试。');
  const minimumHost = typeof release?.body === 'string'
    ? release.body.match(/<!-- codex-remote:min-host=(\d{1,5}\.\d{1,5}\.\d{1,5}) -->/)?.[1] : undefined;
  return { version, minimumHost, android: download(android), androidSha256, androidBytes, windows: download(windows), url: `https://github.com/${repository}/releases/tag/${tag}` };
}

export function hostCompatibility(host: string, mobile: string, connected: boolean, release?: RemoteRelease) {
  if (!connected || !versionPattern.test(host)) return '连接电脑后可核对两端版本。';
  const required = release?.minimumHost ?? (['2.14.0', '2.14.1', '2.15.0', '2.15.1', '2.16.0', '2.17.0', '2.18.0', '2.19.0', '2.20.0', '2.21.0', '2.22.0', '2.22.1', '2.22.2', '2.22.3', '2.22.4', '2.22.5', '2.23.0'].includes(mobile) ? mobile : undefined);
  if (!required) return compareReleaseVersions(host, mobile) === 0
    ? '两端版本一致。' : '检查更新后可核对新版所需的电脑版本。';
  const prefix = release?.minimumHost && release.version !== mobile ? '手机 ' + release.version : '当前手机版本';
  if ((compareReleaseVersions(host, required) ?? -1) >= 0)
    return '电脑版本满足' + prefix + '的配套要求（' + required + ' 及以上）。';
  return prefix + '完整功能需要电脑端 ' + required + ' 及以上。' + (required === '2.14.0'
    ? '请先更新电脑，以使用 Copilot 运行时长与保存状态。原有功能按电脑支持的范围提供。'
    : required === '2.14.1' ? '请先更新电脑，让旧共享服务在任务结束后释放对话。'
    : required === '2.15.0' ? '请先更新电脑，以支持原窗口重连和空闲切号。'
    : required === '2.15.1' ? '请先更新电脑，让切号与断线恢复使用新版校验。'
    : required === '2.16.0' ? '请更新电脑，使用图形任务中心和指定服务重连。'
    : required === '2.17.0' ? '请先更新电脑，以支持本机、远端实验和科研调度核对。'
    : required === '2.23.0' ? '更新电脑后可在版本与更新中回退至 2.22.5。'
    : required === '2.22.5' ? '更新电脑后可在版本与更新中回退至 2.22.4。'
    : required === '2.22.4' ? '更新电脑后可在版本与更新中回退至 2.22.3。'
    : required === '2.22.3' ? '更新电脑后可在版本与更新中回退至 2.22.2。'
    : required === '2.22.2' ? '更新电脑后可在版本与更新中回退至 2.22.1。'
    : required === '2.22.1' ? '更新电脑后可在版本与更新中回退至 2.22.0。'
    : required === '2.22.0' ? '更新电脑后可在版本与更新中回退至 2.21.0。'
    : required === '2.21.0' ? '请先更新电脑，以支持自动识别实验和读取进度。'
    : required === '2.20.0' ? '请先更新电脑，以便完整显示较长的历史回答。'
    : required === '2.19.0' ? '请先更新电脑，修复 Cockpit 切号时的窗口识别。'
    : required === '2.18.0' ? '请先更新电脑，以支持控制核对、切号记录和实验资源显示。' : '建议优先更新电脑。');
}
