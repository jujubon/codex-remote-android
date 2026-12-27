import type { InboxFile } from './deviceTools';
import { cacheScope } from './remoteCache';
import { createRequestId } from '../types/protocol';

export function inboxDirectory(file: InboxFile): string {
  const path = file.path.replaceAll('\\', '/');
  const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
  // Chat uploads live in individual generated subdirectories, one per ticket.
  return file.source === 'chat' ? parent.replace(/\/[A-Za-z0-9_-]{20,}$/, '') : parent;
}

export function directoryKey(folder: string) {
  return cacheScope('inbox', folder.toLowerCase());
}

const storageKey = (scope: string) => 'codex-mobile.inbox-folders.v1.' + scope;

export function readFolders(scope: string, storage?: Pick<Storage, 'getItem'>): string[] {
  try {
    const value: unknown = JSON.parse((storage ?? localStorage).getItem(storageKey(scope)) ?? '[]');
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  } catch { return []; }
}

export function saveFolders(scope: string, ids: string[], storage?: Pick<Storage, 'setItem'>) {
  (storage ?? localStorage).setItem(storageKey(scope), JSON.stringify(ids));
}

export const imageFile = (file: InboxFile) => /\.(?:avif|gif|jpe?g|png|webp)$/i.test(file.fileName);

export function findInbox(files: InboxFile[], query: string, source: string, folder: string, favorites: string[]) {
  const tokens = query.toLowerCase().trim().split(/\s+/);
  return files.filter(file => {
    if (source === 'image' ? !imageFile(file) : source && source !== file.source) return false;
    const key = directoryKey(inboxDirectory(file));
    if (folder === 'favorites' ? !favorites.includes(key) : folder && key !== folder) return false;
    const text = (file.fileName + ' ' + file.path).toLowerCase().replaceAll('\\', '/');
    return tokens.every(token => text.includes(token.replaceAll('\\', '/')));
  });
}

export function inboxItems(value?: InboxFile | InboxFile[]): InboxFile[] {
  return Array.isArray(value) ? value : value ? [value] : [];
}

export function mergeInbox(previous: InboxFile[], incoming: InboxFile[]) {
  return Array.from(new Map([...previous, ...incoming].map(file => [file.id, file])).values());
}

export function attachmentLimit(files: { size: number }[], antigravity: boolean) {
  if (antigravity && files.length > 10) return 'Antigravity 每条消息最多附带 10 个文件，请移除多余附件。';
  if (antigravity && files.reduce((sum, file) => sum + file.size, 0) > 12 * 1024 * 1024)
    return 'Antigravity 附件合计不能超过 12 MB。';
  return '';
}

export type Transfer<T> = { file: T; requestId: string; state: 'ready' | 'active' | 'saved' | 'failed'; detail?: string };

export function startTransfers<T>(files: T[]): Transfer<T>[] {
  return files.map(file => ({ file, requestId: createRequestId('share-file'), state: 'ready' }));
}

// Only explicit user actions enter this loop. Reuse each upload's request ID
// after an ambiguous response, and never repeat a confirmed transfer.
export async function runTransfers<T>(batch: Transfer<T>[], send: (file: T, id: string) => Promise<string>,
  report: (rows: Transfer<T>[]) => void, shouldStop: () => boolean) {
  const rows = [...batch];
  for (let i = 0; i < rows.length && !shouldStop(); i++) {
    const row = rows[i];
    if (row.state === 'saved') continue;
    rows[i] = { ...row, state: 'active', detail: undefined };
    report([...rows]);
    try {
      const detail = await send(row.file, row.requestId);
      rows[i] = { ...row, state: 'saved', detail };
    } catch (error) {
      rows[i] = { ...row, state: 'failed', detail: error instanceof Error ? error.message : '未确认传输结果。' };
    }
    report([...rows]);
  }
  return rows;
}

export type TransferFile = { direction: 'upload'; value: File } | { direction: 'download'; value: InboxFile };
export type TransferRecord = { direction: TransferFile['direction']; name: string; size: number; at: number; confirmed: boolean };

export function transferName(file: TransferFile) {
  return file.direction === 'upload' ? file.value.name : file.value.fileName;
}
export function similarTransfer(file: TransferFile, rows: Transfer<TransferFile>[], records: TransferRecord[]) {
  const same = (name: string, size: number) =>
    size === file.value.size && name.normalize().toLowerCase() === transferName(file).normalize().toLowerCase();
  return rows.some(r => r.file.direction === file.direction && same(transferName(r.file), r.file.value.size))
    || records.some(r => r.direction === file.direction && r.confirmed && same(r.name, r.size));
}
const transferPrefix = 'rove.transfer.receipts.v1.';
export function readReceipts(scope: string): TransferRecord[] {
  if (!scope) return [];
  try {
    const rows = JSON.parse(localStorage.getItem(transferPrefix + scope) || '[]') as TransferRecord[];
    return rows.filter(r => r && (r.direction === 'upload' || r.direction === 'download') && typeof r.name === 'string'
      && Number.isSafeInteger(r.size) && typeof r.confirmed === 'boolean' && Number.isFinite(r.at)
      && r.at <= Date.now() && Date.now() - r.at < 14 * 86400000).slice(0, 40);
  } catch { return []; }
}
export function saveReceipts(scope: string, rows: TransferRecord[]) {
  if (scope) localStorage.setItem(transferPrefix + scope, JSON.stringify(rows.filter(r => Date.now() - r.at < 14 * 86400000).slice(0, 40)));
}
export function clearReceipts(scope?: string) {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key?.startsWith(transferPrefix) && (!scope || key === transferPrefix + scope)) localStorage.removeItem(key);
  }
}
