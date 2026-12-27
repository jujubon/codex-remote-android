import { Capacitor } from '@capacitor/core';
import { useContext, useRef } from 'react';
import { shareFileToComputer } from '../lib/deviceTools';
import type { RemoteConfig } from '../lib/configStore';
import { similarTransfer, startTransfers, transferName } from '../lib/fileCenter';
import { useFileBatch } from '../hooks/useFileBatch';
import { TransferContext } from '../hooks/useTransferDesk';
import { TransferLog } from './TransferLog';
import { CloseIcon, UploadIcon } from './Icons';
import './file-center.css';

export function BatchProgress<T>({ batch, name, disabled, upload = false, mixed = false, duplicate, confirmation }: {
  mixed?: boolean; duplicate?: (file: T, index: number) => boolean; confirmation?: (file: T) => string;
  batch: ReturnType<typeof useFileBatch<T>>; name: (file: T) => string; disabled: boolean; upload?: boolean;
}) {
  const { rows, busy, stopping } = batch;
  if (!rows.length) return null;
  const completed = rows.filter(row => row.state === 'saved').length;
  const pending = rows.length - completed;
  const failed = rows.filter(row => row.state === 'failed').length;
  const verb = mixed ? '传输' : upload ? '上传' : '下载';
  const saved = mixed ? '已完成' : upload ? '已接收' : Capacitor.isNativePlatform() ? '已保存' : '已交给浏览器';
  const active = rows.findIndex(row => row.state === 'active');
  const duplicates = rows.map((item, i) => item.state === 'ready' && duplicate?.(item.file, i));
  return <div className="file-batch" id={mixed ? 'transfer-queue' : undefined}>
    <div role="status">{saved} {completed}/{rows.length}{failed > 0 && ` · ${failed} 项未确认`}
      {busy && !stopping && active >= 0 && ` · 正在${verb}第 ${active + 1} 项`}
      {!busy && pending > failed && ` · ${pending - failed} 项待${verb}`}</div>
    <progress className="transfer-progress" aria-label={verb + '已完成文件数'} value={completed} max={rows.length} />
    {batch.routeChanged && pending > 0 && (!busy || stopping) && <small role="status">{busy ? '线路变化，正在等待当前项回执。'
      : '线路变化，剩余项已暂停。确认接收情况后可继续。'}</small>}
    <ul>{rows.map((item, index) => <li key={item.requestId} data-state={item.state}>
      <span><strong>{name(item.file)}</strong>{duplicates[index] && <small className="transfer-match">同名且大小相同，请核对是否重复</small>}{item.detail && <small>{item.detail}</small>}</span>
      <span>{item.state === 'active' ? verb + '中' : item.state === 'failed' ? '未确认' : item.state === 'saved' ? confirmation?.(item.file) || saved : '待' + verb}</span>
      {!busy && item.state === 'failed' && <button type="button" className="dock-link transfer-retry"
        aria-label={'重试 ' + name(item.file)} disabled={disabled} onClick={() => void batch.start(rows, item.requestId)}>重试</button>}
      {(upload || mixed) && !busy && (item.state === 'ready' || mixed && item.state === 'failed') && <button type="button" className="nav-icon-button"
        aria-label={'移除 ' + name(item.file)} onClick={() => batch.setRows(rows.filter(row => row !== item))}><CloseIcon /></button>}
    </li>)}</ul>
    {failed > 0 && <small>请核对接收位置，避免重复保存。重试时会跳过成功项。</small>}
    <div className="file-batch-actions">
      {busy ? <button className="secondary-button" type="button" disabled={stopping}
        onClick={batch.stop}>{stopping ? '等待当前项完成' : '当前项完成后停止'}</button> : <>
        {pending > 0 && <button type="button" className="primary-button" disabled={disabled}
          onClick={() => void batch.start()}>{duplicates.some(Boolean) ? '仍要传输' : failed ? '重试未完成' : completed || batch.routeChanged ? '继续' + verb : verb} {pending} 项</button>}
        <button type="button" className="secondary-button" onClick={() => batch.setRows([])}>{pending ? '取消' : '完成'}</button>
      </>}
    </div>
  </div>;
}

export function UploadFiles({ config, disabled, onComplete, connected, route = config.serverUrl }: {
  config: RemoteConfig; connected: boolean; route?: string; disabled: boolean; onComplete?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const desk = useContext(TransferContext);
  const batch = useFileBatch<File>(async (file, id) => {
    const result = await shareFileToComputer(config, file, id);
    return result.fileName === file.name ? '' : result.fileName;
  }, onComplete, connected ? route : '');
  const busy = desk?.batch.busy ?? batch.busy;
  const count = desk?.batch.rows.length ?? batch.rows.length;
  return <>
    <input hidden ref={input} type="file" multiple onChange={event => {
      const selected = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      if (desk) { desk.enqueue(selected.map(value => ({ direction: 'upload', value }))); return; }
      if (selected.length && !batch.busy) batch.setRows(current => [...current, ...startTransfers(selected)]);
    }} />
    <button type="button" className={count ? 'secondary-button file-select-action' : 'primary-button file-select-action'}
      disabled={disabled || busy} onClick={() => input.current?.click()}>
      <UploadIcon aria-hidden="true" />{count ? '继续选择文件' : '分享文件到电脑'}
    </button>
    {desk ? <>
      <BatchProgress batch={desk.batch} mixed disabled={disabled}
        confirmation={file => file.direction === 'upload' ? '已接收' : Capacitor.isNativePlatform() ? '已保存' : '已交给浏览器'}
        duplicate={(file, i) => similarTransfer(file, desk.batch.rows.slice(0, i), desk.receipts)}
        name={file => (file.direction === 'upload' ? '发送 · ' : '下载 · ') + transferName(file)} />
      <TransferLog desk={desk} />
    </> :
      <BatchProgress batch={batch} upload disabled={disabled} name={file => file.name} />}
  </>;
}
