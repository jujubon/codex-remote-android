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
  inboxId?: string;
  registerInbox: (id: string) => Promise<RemoteUploadResult>;
  uploadFile: (file: File, progress: (sent: number, total: number) => void) => Promise<RemoteUploadResult>;
  onProgress?: (progress: AttachmentProgress) => void;
}

type SavedUpload = { scope: string; result: RemoteUploadResult };

// Only reuse confirmed uploads from this in-memory draft. A name, size and
// timestamp do not identify file contents. Never persist tickets or paths.
export class AttachmentUploads {
  private readonly files = new WeakMap<File, SavedUpload>();
  private inbox?: SavedUpload & { id: string };

  async prepare({ scope, files, inboxId, registerInbox, uploadFile, onProgress }: Batch) {
    const uploads: RemoteUploadResult[] = [];
    const count = files.length + Number(Boolean(inboxId));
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

    if (inboxId) {
      await add('收件箱文件', this.inbox?.id === inboxId ? valid(this.inbox) : undefined, async () => {
        const result = await registerInbox(inboxId);
        this.inbox = { scope, id: inboxId, result };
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
        if (this.inbox?.scope === scope && this.inbox.id === inboxId) this.inbox = undefined;
      },
    };
  }
}
