import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { toWebSocketUrl } from './configStore';

type PairingInvite = { serverUrl: string; code: string };
export const isPairedDeviceToken = (token?: string) => /^cmrd1\.[0-9a-f]{32}\.[0-9a-f]{64}$/.test(token ?? '');

export function parsePairingInvite(text: string): PairingInvite {
  try {
    if (text.length > 500) throw new Error();
    const value = JSON.parse(text);
    if (value?.v !== 1 || typeof value.code !== 'string' || !/^[0-9a-f]{32}\.[0-9a-f]{64}$/.test(value.code)) throw new Error();
    if (typeof value.serverUrl !== 'string') throw new Error();
    const url = new URL(value.serverUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/'
        || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error();
    toWebSocketUrl(url.origin);
    return { serverUrl: url.origin, code: value.code };
  } catch {
    throw new Error('无法识别这张配对码，请使用电脑「设备配对」窗口中的二维码。');
  }
}

export async function readPairingImage(file: File): Promise<PairingInvite> {
  if (file.size > 24 * 1024 * 1024) throw new Error('图片过大，请选择小于 24 MB 的图片。');
  const [{ default: decode }, bitmap] = await Promise.all([import('jsqr'), createImageBitmap(file)]);
  try {
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('无法读取图片，请重新选择。');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const result = decode(pixels.data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
    if (!result) throw new Error('图片里未找到清晰的二维码，请重新选择。');
    return parsePairingInvite(result.data);
  } finally { bitmap.close(); }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');

export async function preparePairing(invite: PairingInvite) {
  const token = 'cmrd1.' + invite.code.split('.')[0] + '.' + hex(crypto.getRandomValues(new Uint8Array(32)));
  const tokenDigest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
  return { ...invite, token, tokenDigest };
}

export async function pairingRequest(serverUrl: string, route: 'claim' | 'status',
  options: { body?: object; token?: string; signal?: AbortSignal }) {
  const url = new URL('/api/pairing/' + route, serverUrl).href;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = 'Bearer ' + options.token;
  const response = Capacitor.isNativePlatform()
    ? await CapacitorHttp.request({ url, method: 'POST', headers, data: options.body,
      disableRedirects: true, connectTimeout: 5000, readTimeout: 5000 })
    : await fetch(url, { method: 'POST', headers, body: options.body ? JSON.stringify(options.body) : undefined,
      redirect: 'error', signal: options.signal ?? AbortSignal.timeout(5500) })
      .then(async value => ({ status: value.status, data: await value.json().catch(() => ({})) }));
  if (response.status < 200 || response.status >= 300) {
    throw new Error(typeof response.data?.error === 'string' ? response.data.error : '无法连接配对服务，请检查电脑地址和版本。');
  }
  return response.data as { confirmation?: string; stage?: string };
}
