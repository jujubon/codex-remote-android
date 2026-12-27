import { useCallback, useEffect, useRef, useState } from 'react';
import { writePhoneClipboard } from '../lib/deviceTools';
import { keepClip, type LocalClip, type RoutePoint } from '../lib/sessionTools';
import './session-tools.css';

export function RouteTimeline({ rows }: { rows: RoutePoint[] }) {
  const disconnected = rows.find(r => r.name === '未连接' && r.note);
  const changes = rows.filter((item, i) => rows[i + 1] && item.name !== rows[i + 1].name).length;
  return <details className="session-tools">
    <summary>近期线路变化 · {changes} 次状态切换
      {disconnected && <small>最近断开 · {disconnected.note}</small>}
    </summary>
    <small>本机最多保留近 7 天的 24 条记录。相同线路合并显示最近延迟。</small>
    {rows.map((item, i) => <div className="route-event" key={i}>
      <time>{new Date(item.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
      <span>{item.name}{item.note && <><br /><small>{item.note}</small></>}</span>
      <strong>{typeof item.rtt === 'number' ? Math.round(item.rtt) + ' ms' : item.rtt === 'timeout' ? '超时' : '—'}</strong>
    </div>)}
  </details>;
}

export function useLocalClips(scope: string) {
  const [enabled, setEnabled] = useState(false);
  const [rows, setRows] = useState<LocalClip[]>([]);
  const version = useRef(0);
  const [notice, setNotice] = useState('');
  const clear = useCallback(() => {
    version.current++;
    setEnabled(false);
    setRows([]);
    setNotice('');
  }, []);
  useEffect(() => {
    const pause = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', pause);
    return () => { document.removeEventListener('visibilitychange', pause); clear(); };
  }, [scope, clear]);
  const current = version.current;
  function capture(text: string) {
    if (enabled && !document.hidden && current === version.current) {
      setRows(items => keepClip(items, text));
      setNotice(text.length > 4000 ? '过长文本未收录。' : '');
    }
  }
  const panel = <div className="session-tools">
    <label><input type="checkbox" checked={enabled} onChange={e => e.target.checked ? setEnabled(true) : clear()} />
      临时记录手动互传的文字</label>
    {enabled && <>
      <small>最多 12 条，只在本页保留。切到后台或离开本页会清空，包括固定项。请勿记录敏感内容。</small>
      {rows.map(r => <div key={r.text} className="session-clip">
        <button type="button" aria-label="复制到手机" onClick={() => void writePhoneClipboard(r.text)
          .then(() => setNotice('已复制到手机。'), () => setNotice('复制失败，请检查权限。'))}>{r.text}</button>
        <button type="button" aria-pressed={r.fixed} onClick={() => setRows(items => items.map(i => i === r ? { ...i, fixed: !i.fixed } : i)
          .sort((a, b) => Number(b.fixed) - Number(a.fixed)))}>{r.fixed ? '取消固定' : '固定'}</button>
      </div>)}
      {notice && <span role="status">{notice}</span>}
    </>}
  </div>;
  return { capture, panel };
}
