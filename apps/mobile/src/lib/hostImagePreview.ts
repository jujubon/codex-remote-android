import { createRemoteDownloadTicket, downloadRemoteFile, type RemoteDownloadResult, type RemoteFileTransferConfig } from './fileTransfer';

export type ImageRequest = 'preview' | 'retry';
export type AttachmentLoader = (path: string, signal?: AbortSignal, request?: ImageRequest) =>
  Promise<{ url: string; fileName: string; mimeType: string; size: number; session?: AbortSignal }>;

const byteLimit = 12 * 1024 * 1024;
const maxEntries = 8;
const lifetime = 60_000;

// Never share a URL between components. A mounted image owns its own object URL.
// A fresh ticket confirms the exact file and current permission even on a hit.
export class HostImagePreviews {
  private entries = new Map<string, { result: RemoteDownloadResult; modifiedAt: number; expires: number }>();
  private session = new AbortController();
  get signal() { return this.session.signal; }

  clear() {
    this.session.abort();
    this.session = new AbortController();
    this.entries.clear();
  }

  async load(config: RemoteFileTransferConfig, path: string, request: ImageRequest, signal: AbortSignal) {
    const key = JSON.stringify([config.serverUrl, path]);
    const ticket = await createRemoteDownloadTicket(config, path, signal).catch(error => {
      if (!signal.aborted) this.entries.delete(key);
      throw error;
    });
    signal.throwIfAborted();
    const cached = this.entries.get(key);
    this.entries.delete(key);
    if (request === 'preview' && cached && cached.expires > Date.now() && cached.modifiedAt === ticket.modifiedAt &&
        cached.result.size === ticket.size && cached.result.mimeType === ticket.mimeType && cached.result.fileName === ticket.fileName) {
      this.entries.set(key, cached);
      return cached.result;
    }
    const result = await downloadRemoteFile(config, ticket.id, signal);
    signal.throwIfAborted();
    const { modifiedAt } = ticket;
    if (typeof modifiedAt === 'number' && Number.isFinite(modifiedAt) && result.size === ticket.size &&
        result.size <= byteLimit && result.mimeType.startsWith('image/')) {
      this.entries.set(key, { result, modifiedAt, expires: Date.now() + lifetime });
      let bytes = 0;
      for (const entry of this.entries.values()) bytes += entry.result.size;
      for (const [id, entry] of this.entries) {
        if (this.entries.size <= maxEntries && bytes <= byteLimit) break;
        this.entries.delete(id);
        bytes -= entry.result.size;
      }
    }
    return result;
  }
}

export function imageAccessProblem(error: unknown): string | undefined {
  if (!(error instanceof Error)) return;
  if (/file does not exist|no longer available/i.test(error.message)) return '电脑上的原图已移除或移动。';
  if (/outside the allowed roots/i.test(error.message)) return '电脑尚未共享这张图片。请确认电脑端已更新并刷新对话。';
  if (/unauthorized|没有执行此操作的权限/i.test(error.message)) return '当前设备没有图片访问权限，请检查配对和文件权限。';
}
