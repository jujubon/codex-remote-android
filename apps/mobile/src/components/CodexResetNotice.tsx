import { Capacitor } from '@capacitor/core';
import { nativeBrowser } from '../lib/nativeBrowser';
import { useEffect, useState } from 'react';
import { freshness, planCountdown, readResets, resetSite, type ResetStatus } from '../lib/codexResets';
import { ExternalLinkIcon, UpdateIcon } from './Icons';
import './codex-reset-notice.css';

const localTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function CodexResetNotice() {
  const [data, setData] = useState<ResetStatus>();
  const [now, setNow] = useState(Date.now);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    let controller: AbortController | undefined;
    let next = 0;
    function update(force = false) {
      if (document.hidden) return;
      const time = Date.now();
      setNow(time);
      if (controller || (!force && time < next)) return;
      const request = controller = new AbortController();
      setBusy(true);
      readResets(request.signal, force).then(result => {
        if (request.signal.aborted) return;
        setData(result);
        setFailed(false);
        next = Math.min(result.checkedAt + freshness, result.plannedAt && result.plannedAt > time ? result.plannedAt : Infinity);
      }).catch(() => {
        if (request.signal.aborted) return;
        next = Date.now() + freshness;
        setFailed(true);
        setData(undefined);
      }).finally(() => {
        if (!request.signal.aborted) { controller = undefined; setBusy(false); }
      });
    }
    const tick = () => update();
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    update(attempt > 0);
    return () => {
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [attempt]);

  const planned = data?.plannedAt;
  return <section aria-label="公开重置公告" className="usage-card reset-notice">
    <div className="usage-heading">
      <h3>公开重置公告</h3>
      <button type="button" className="nav-icon-button usage-icon-button" aria-label="刷新重置公告"
        disabled={busy} onClick={() => setAttempt(current => current + 1)}><UpdateIcon /></button>
    </div>
    <div className="reset-announcement">
      <div role="status">
        {failed ? '公告暂时无法读取，可打开网站查看。' : !data ? '正在查询公告…'
          : planned ? <><strong>计划 {localTime.format(planned)}</strong><span>{planCountdown(planned, now)}</span></>
          : data.scheduled ? '已公布重置计划，时间待定' : '暂无新的重置安排'}
      </div>
      {data?.latestAt && <small>上次公告 {localTime.format(data.latestAt)}</small>}
    </div>
    <div className="reset-source">
      <small>手机当地时间 · 个人额度见上方</small>
      <a href={resetSite} target="_blank" rel="noopener noreferrer" onClick={event => {
        if (fallback || Capacitor.getPlatform() !== 'android') return;
        event.preventDefault();
        void nativeBrowser.openCodexResets().catch(() => setFallback(true));
      }}>Codex Resets <ExternalLinkIcon aria-hidden="true" /></a>
    </div>
    {fallback && <small role="status">无法打开应用内标签页，再点链接可用浏览器查看。</small>}
  </section>;
}
