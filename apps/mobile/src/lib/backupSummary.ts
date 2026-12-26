import type { TrainingBackup } from './trainingBackup';

export type BackupKind = 'personal' | 'training';
export type BackupCount = { label: string; added: number; skipped: number };
type Receipt = { at: number; files: number; parts: string[] };
const receiptKey = (kind: BackupKind) => 'rovedock.backup-receipt.v1.' + kind;
const knownParts = ['待办', '健身', '备忘录', '身材记录', '配对电脑', '文件'];

export function readBackupReceipt(kind: BackupKind): Receipt | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(receiptKey(kind)) ?? 'null');
    if (value && Number.isSafeInteger(value.at) && value.at > 0 && value.at <= 8640000000000000 &&
        Number.isSafeInteger(value.files) && value.files > 0 && Array.isArray(value.parts) &&
        value.parts.length <= knownParts.length && value.parts.every((key: string) => knownParts.includes(key))) {
      return { at: value.at, files: value.files, parts: value.parts };
    }
  } catch { /* Receipt storage is optional. */ }
  return undefined;
}

// Only record successful, complete exports. Never store paths, contents or identifiers.
export function recordBackupReceipt(kind: BackupKind, files: number, labels: string[]): Receipt {
  const receipt = { at: Date.now(), files, parts: knownParts.filter(label => labels.includes(label)) };
  try { localStorage.setItem(receiptKey(kind), JSON.stringify(receipt)); } catch { /* Export already succeeded. */ }
  return receipt;
}

export function trainingCounts(backup: TrainingBackup, changes: {
  workouts: number; measurements: number; templates: boolean; profile: boolean;
}): BackupCount[] {
  return [
    { label: '训练记录', added: changes.workouts, skipped: backup.workouts.length - changes.workouts },
    { label: '测量天数', added: changes.measurements, skipped: backup.measurements.length - changes.measurements },
    { label: '模板集', added: Number(changes.templates), skipped: Number(!changes.templates) },
    { label: '训练档案', added: Number(changes.profile), skipped: Number(Boolean(backup.profile) && !changes.profile) },
  ];
}
