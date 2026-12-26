import type { RemoteUploadResult } from './fileTransfer';

export interface AttachmentProgress {
  stage: 'uploading' | 'failed' | 'uploaded';
  index: number;
  count: number;
  name: string;
  percent?: number;
  reused: number;
}

interface Batch {
  scope: string;
  files: File[];
  inboxId?: string | string[];
  registerInbox: (id: string) => Promise<RemoteUploadResult>;
  uploadFile: (file: File, progress: (sent: number, total: number) => void) => Promise<RemoteUploadResult>;
  onProgress?: (progress: AttachmentProgress) => void;
}

type SavedUpload = { scope: string; result: RemoteUploadResult };

// Only reuse confirmed uploads from this in-memory draft. A name, size and
// timestamp do not identify file contents. Never persist tickets or paths.
export class AttachmentUploads {
  private readonly files = new WeakMap<File, SavedUpload>();
  private readonly inbox = new Map<string, SavedUpload>();

  async prepare({ scope, files, inboxId, registerInbox, uploadFile, onProgress }: Batch) {
    const uploads: RemoteUploadResult[] = [];
    const ids = Array.isArray(inboxId) ? [...new Set(inboxId)] : inboxId ? [inboxId] : [];
    const count = files.length + ids.length;
    let reused = 0;
    const valid = (entry?: SavedUpload) => entry?.scope === scope && entry.result.expiresAt > Date.now() + 30_000
      ? entry.result : undefined;

    const add = async (name: string, cached: RemoteUploadResult | undefined,
      load: (report: (sent: number, total: number) => void) => Promise<RemoteUploadResult>) => {
      if (cached) {
        reused++;
        uploads.push(cached);
        return;
      }
      const index = uploads.length + 1;
      let percent: number | undefined;
      onProgress?.({ stage: 'uploading', count, index, name, reused });
      try {
        const result = await load((sent, total) => {
          if (total <= 0) return;
          const next = Math.min(100, Math.max(0, Math.floor(sent * 100 / total)));
          if (percent === next) return;
          percent = next;
          onProgress?.({ stage: 'uploading', count, index, name, percent, reused });
        });
        uploads.push(result);
      } catch (error) {
        onProgress?.({ stage: 'failed', count, index, name, reused });
        throw error;
      }
    };

    for (const [id, entry] of this.inbox) if (!valid(entry)) this.inbox.delete(id);
    for (const id of ids) {
      await add('收件箱文件', valid(this.inbox.get(id)), async () => {
        const result = await registerInbox(id);
        this.inbox.set(id, { scope, result });
        return result;
      });
    }
    for (const file of files) {
      await add(file.name, valid(this.files.get(file)), async report => {
        const result = await uploadFile(file, report);
        this.files.set(file, { scope, result });
        return result;
      });
    }

    if (count) onProgress?.({ stage: 'uploaded', count, index: count, name: '', reused });
    return {
      uploads,
      // Once turn.start is written, an absent receipt is ambiguous. Never
      // automatically resubmit or let another request consume those uploads.
      dispatched: () => {
        for (const file of files) if (this.files.get(file)?.scope === scope) this.files.delete(file);
        for (const id of ids) if (this.inbox.get(id)?.scope === scope) this.inbox.delete(id);
      },
    };
  }
}
