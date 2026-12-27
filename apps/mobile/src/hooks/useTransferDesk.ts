import { createContext, useLayoutEffect, useRef, useState } from 'react';
import { useFileBatch } from './useFileBatch';
import { shareFileToComputer } from '../lib/deviceTools';
import { downloadInboxFile } from '../lib/inboxDownload';
import { clearReceipts, readReceipts, saveReceipts, similarTransfer, startTransfers, transferName,
  type TransferFile, type TransferRecord } from '../lib/fileCenter';
import type { RemoteConfig } from '../lib/configStore';

// File handles and download tickets never go into persistent history. A change of
// pairing invalidates the live queue, even if the next connection uses the same URL.
export function useTransferDesk(scope: string, config: RemoteConfig | null | undefined, route: string, canDownload: boolean) {
  const [receipts, setReceipts] = useState<TransferRecord[]>([]);
  const [warning, setWarning] = useState('');
  const [revision, setRevision] = useState(0);
  const history = useRef<TransferRecord[]>([]);
  const binding = useRef(0);
  useLayoutEffect(() => {
    history.current = readReceipts(scope);
    setReceipts(history.current);
    setWarning('');
    return () => { binding.current++; };
  }, [scope]);
  const batch = useFileBatch<TransferFile>(async (file, requestId) => {
    if (!config || !scope || !route) throw Error('请重新连接电脑。');
    const session = binding.current;
    let confirmed = false;
    try {
      if (file.direction === 'download') {
        if (!canDownload) throw Error('请更新电脑端后重试下载。');
        const result = await downloadInboxFile(config, file.value);
        confirmed = true;
        return result;
      }
      const saved = await shareFileToComputer(config, file.value, requestId);
      confirmed = true;
      if (session === binding.current) setRevision(n => n + 1);
      return saved.fileName === file.value.name ? '' : saved.fileName;
    } finally {
      if (session === binding.current) {
        const entry: TransferRecord = { direction: file.direction, name: transferName(file), size: file.value.size,
          at: Date.now(), confirmed };
        history.current = [entry, ...history.current].slice(0, 40);
        setReceipts(history.current);
        try { saveReceipts(scope, history.current); setWarning(''); }
        catch { setWarning('本机空间不足，本次传输记录仅暂存。'); }
      }
    }
  }, undefined, route, scope);
  function enqueue(files: TransferFile[], immediate = false) {
    if (!files.length || batch.busy || !scope) return;
    const next = startTransfers(files);
    if (immediate && !batch.rows.some(r => r.state !== 'saved') &&
      !next.some((row, i) => similarTransfer(row.file, next.slice(0, i), receipts))) {
      void batch.start(next);
      return;
    }
    batch.setRows(previous => [...previous.filter(r => r.state !== 'saved'), ...next]);
  }
  function clear() {
    try {
      if (scope) clearReceipts(scope);
      history.current = [];
      setReceipts([]);
      setWarning('');
    } catch { setWarning('传输记录未能清除，请重试。'); }
  }
  return { batch, enqueue, revision, receipts, clear, warning };
}
export type TransferDesk = ReturnType<typeof useTransferDesk>;
export const TransferContext = createContext<TransferDesk | undefined>(undefined);
