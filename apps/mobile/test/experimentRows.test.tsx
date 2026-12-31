import type { ExperimentInventory, ExperimentItem } from '@codex-mobile/protocol';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExperimentRows } from '../src/components/ExperimentPanel';

const detected: ExperimentItem = {
  id: 'a'.repeat(32), source: 'local', kind: 'detected', title: '训练一', project: '项目甲',
  state: 'observed', badge: '进程在场', detail: '暂无可核实进度', resources: '4 个进程',
  advice: '', active: true, held: false, current: 0, total: 0, actions: [],
};

function view(rows: ExperimentItem[], patch: Partial<ExperimentInventory> = {}, loading = false) {
  const data: ExperimentInventory = {
    ok: true, source: 'local', checkedAt: Date.now(), available: true, incomplete: false,
    message: '', discovery: 'ok', rows, ...patch,
  };
  return renderToStaticMarkup(<ExperimentRows data={data} loading={loading} choose={() => {}} />);
}

describe('experiment list', () => {
  it('renders a measured zero, the record time and progress note even when paused', () => {
    const at = new Date(2026, 4, 16, 14, 5).getTime() / 1000;
    const html = view([{ ...detected, source: 'remote', state: 'externalPaused', badge: '已暂停',
      at, progressUnit: '步', total: 120, progressNote: '已核验 0 步' }], { source: 'remote' });
    expect(html).toContain('已暂停');
    expect(html).toContain('已核验 0 步');
    expect(html).toMatch(/<progress[^>]*aria-valuetext="0 \/ 120 步"[^>]*value="0" max="120"/);
    expect(html).toMatch(/<summary>记录于 [^<]*14:05<\/summary>/);
    expect(html).not.toContain('<button');
  });

  it('keeps percentages separate from raw counters with an unknown total', () => {
    const percent = view([{ ...detected, progressUnit: '%', current: 27, total: 100 }]);
    expect(percent).toContain('aria-valuetext="27%"');
    expect(percent).not.toContain('27 / 100');
    const steps = view([{ ...detected, progressUnit: '步', current: 47 }]);
    expect(steps).toContain('47 步');
    expect(steps).not.toMatch(/<progress|47 \/|%/);
  });

  it('never treats observed process counts as progress or enables controls on inferred records', () => {
    const html = view([{ ...detected, state: 'running', actions: ['pause'], target: 'b'.repeat(64) },
      { ...detected, id: 'b'.repeat(32), title: '进程组', kind: 'observed', current: 4, total: 8,
        detail: '在场 4 · 原登记 8' }]);
    expect(html).toContain('暂无可核实进度');
    expect(html).toContain('<summary>进程详情</summary>');
    expect(html).toContain('<h2>原登记进程</h2>');
    expect(html).toContain('在场 4 · 原登记 8');
    expect(html).not.toMatch(/<progress|<button|记录于|0%/);
  });

  it('groups experiments by project without conflating unavailable and empty sources', () => {
    const html = view([detected, { ...detected, id: 'b'.repeat(32), project: '项目乙', title: '验证' },
      { ...detected, id: 'c'.repeat(32), title: '训练二' }]);
    expect(html.match(/<h[23]>[^<]+/g)).toEqual(['<h2>项目甲', '<h3>训练一', '<h3>训练二', '<h2>项目乙', '<h3>验证']);
    expect(view([])).toContain('暂未识别到实验');
    expect(view([], { source: 'fleet', discovery: undefined })).toContain('暂无调度记录');
    expect(view([], { discovery: 'unavailable' })).not.toContain('暂未识别到实验');
  });

  it('keeps progress and confirmed actions for cooperative experiments only', () => {
    const row: ExperimentItem = { ...detected, kind: 'cooperative', state: 'running', badge: '运行中',
      current: 7, total: 10, detail: '第 7 步', actions: ['pause'], target: 'f'.repeat(64) };
    const html = view([row]);
    expect(html).toMatch(/<progress[^>]*value="7" max="10"/);
    expect(html).toContain('aria-haspopup="dialog">暂停实验</button>');
    expect(view([row], {}, true)).toMatch(/<button[^>]*disabled/);
    expect(view([row], { incomplete: true })).not.toContain('<button');
    expect(view([row], { source: 'remote' })).not.toContain('<button');
  });
});
