import { Capacitor } from '@capacitor/core';
import type { BackupCount, readBackupReceipt } from '../lib/backupSummary';
import './backup-summary.css';

export function BackupSummary({ receipt }: { receipt: ReturnType<typeof readBackupReceipt> }) {
  if (Capacitor.getPlatform() !== 'android' && !receipt?.parts.includes('配对电脑')) {
    return <p className="utility-muted">浏览器无法确认文件是否已保存，请核对下载列表。</p>;
  }
  if (!receipt) return <p className="utility-muted">本机暂无完整导出记录。已有的备份文件仍可恢复。</p>;
  return <section className="backup-summary" aria-label="最近备份">
    <strong>上次完整导出 · {receipt.files} 份</strong>
    <small>{new Date(receipt.at).toLocaleString()} · {receipt.parts.join('、')}</small>
  </section>;
}

export function RestoreSummary({ at, counts }: { at: number; counts: BackupCount[] }) {
  return <section className="backup-summary" aria-label="恢复预览">
    <strong>恢复预览</strong>
    <small>备份时间 · {new Date(at).toLocaleString()}</small>
    <table><thead><tr><th>内容</th><th>新增</th><th>重复跳过</th></tr></thead>
      <tbody>{counts.filter(item => item.added + item.skipped > 0).map(item =>
        <tr key={item.label}><th scope="row">{item.label}</th><td>{item.added}</td><td>{item.skipped}</td></tr>)}</tbody>
    </table>
    <p>{counts.some(item => item.added > 0) ? '只补充缺少的记录，保留本机已有内容。' : '无需合并，当前备份没有新记录。'}</p>
  </section>;
}
