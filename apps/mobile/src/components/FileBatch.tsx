import { Capacitor } from '@capacitor/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { shareFileToComputer } from '../lib/deviceTools';
import type { RemoteConfig } from '../lib/configStore';
import { runTransfers, startTransfers, type Transfer } from '../lib/fileCenter';
import { CloseIcon } from './Icons';
import './file-center.css';

export function useFileBatch<T>(send: (file: T, id: string) => Promise<string>, completed?: () => void) {
  const [rows, setRows] = useState<Transfer<T>[]>([]);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const current = useRef<{ stop: boolean } | null>(null);
  useLayoutEffect(() => () => { current.current = null; }, []);
  async function start(batch = rows) {
    if (current.current || !batch.length) return;
    const job = { stop: false };
    current.current = job;
    setBusy(true);
    setStopping(false);
    const updated = await runTransfers(batch, send, state => {
      if (current.current === job) setRows(state);
    }, () => current.current !== job || job.stop);
    if (current.current !== job) return;
    current.current = null;
    setBusy(false);
    setStopping(false);
    if (updated.some((row, i) => row.state === 'saved' && batch[i].state !== 'saved')) completed?.();
  }
  function stop() {
    if (current.current) {
      current.current.stop = true;
      setStopping(true);
    }
  }
  return { rows, setRows, start, stop, busy, stopping };
}

export function BatchProgress<T>({ batch, name, disabled, upload = false }: {
  batch: ReturnType<typeof useFileBatch<T>>; name: (file: T) => string; disabled: boolean; upload?: boolean;
}) {
  const { rows, busy, stopping } = batch;
  if (!rows.length) return null;
  const completed = rows.filter(row => row.state === 'saved').length;
  const pending = rows.length - completed;
  const failed = rows.filter(row => row.state === 'failed').length;
  const verb = upload ? '上传' : '下载';
  const saved = upload ? '已接收' : Capacitor.isNativePlatform() ? '已保存' : '已交给浏览器';
  return <div className="file-batch">
    <div role="status">{saved} {completed}/{rows.length}{failed > 0 && ` · ${failed} 项未确认`}</div>
    <ul>{rows.map(item => <li key={item.requestId} data-state={item.state}>
      <span><strong>{name(item.file)}</strong>{item.detail && <small>{item.detail}</small>}</span>
      <span>{item.state === 'active' ? verb + '中' : item.state === 'failed' ? '未确认' : item.state === 'saved' ? saved : '待' + verb}</span>
      {upload && !busy && item.state === 'ready' && <button type="button" className="nav-icon-button"
        aria-label={'移除 ' + name(item.file)} onClick={() => batch.setRows(rows.filter(row => row !== item))}><CloseIcon /></button>}
    </li>)}</ul>
    {failed > 0 && <small>请核对接收位置，避免重复保存。重试时会跳过成功项。</small>}
    <div className="file-batch-actions">
      {busy ? <button className="secondary-button" type="button" disabled={stopping}
        onClick={batch.stop}>{stopping ? '等待当前项完成' : '当前项完成后停止'}</button> : <>
        {pending > 0 && <button type="button" className="primary-button" disabled={disabled}
          onClick={() => void batch.start()}>{failed ? '重试未完成' : verb} {pending} 项</button>}
        <button type="button" className="secondary-button" onClick={() => batch.setRows([])}>{pending ? '取消' : '完成'}</button>
      </>}
    </div>
  </div>;
}

export function UploadFiles({ config, disabled, onComplete }: { config: RemoteConfig; disabled: boolean; onComplete?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const batch = useFileBatch<File>(async (file, id) => {
    const result = await shareFileToComputer(config, file, id);
    return result.fileName === file.name ? '' : result.fileName;
  }, onComplete);
  return <>
    <input hidden ref={input} type="file" multiple onChange={event => {
      const selected = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      if (selected.length && !batch.busy) batch.setRows(current => [...current, ...startTransfers(selected)]);
    }} />
    <button type="button" className="secondary-button" disabled={disabled || batch.busy}
      onClick={() => input.current?.click()}>{batch.rows.length ? '继续选择文件' : '分享文件到电脑'}</button>
    <BatchProgress batch={batch} upload disabled={disabled} name={file => file.name} />
  </>;
}
