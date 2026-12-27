import type { AttachmentProgress } from './attachmentUpload';

export type UploadReporter = ((progress: AttachmentProgress) => void) & { signal?: AbortSignal };

export const stoppedUpload = () => new DOMException('上传已取消，消息未发送。', 'AbortError');
export function checkUpload(signal?: AbortSignal) {
  if (signal?.aborted) throw stoppedUpload();
}

// One operation per draft. Reopening the same chat can still cancel the
// transfer. Release the handle before waiting for a submitted turn's receipt.
type Handle = { controller: AbortController; progress: AttachmentProgress };
const active = new Map<string, Handle>();
const events = new EventTarget();
export const uploading = (key: string) => active.get(key)?.progress;
export function observeUpload(key: string, notify: () => void) {
  events.addEventListener(key, notify);
  return () => events.removeEventListener(key, notify);
}
export function startUpload(key: string, count: number, report: (p: AttachmentProgress) => void) {
  const controller = new AbortController();
  const finish = () => {
    if (active.get(key)?.controller !== controller) return;
    active.delete(key);
    events.dispatchEvent(new Event(key));
  };
  const update = (progress: AttachmentProgress) => {
    if (active.get(key)?.controller !== controller) return;
    if (progress.stage !== 'uploading') finish();
    else {
      active.set(key, { controller, progress });
      events.dispatchEvent(new Event(key));
    }
    report(progress);
  };
  active.set(key, { controller, progress: { stage: 'uploading', index: 1, count, name: '', reused: 0 } });
  events.dispatchEvent(new Event(key));
  return { report: Object.assign(update, { signal: controller.signal }), finish };
}
export function cancelUpload(key: string) {
  active.get(key)?.controller.abort();
}

export function untilCancelled<T>(job: Promise<T>, signal?: AbortSignal) {
  if (!signal) return job;
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(stoppedUpload());
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    job.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}
