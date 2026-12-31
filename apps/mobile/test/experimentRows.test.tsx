import type { ExperimentInventory, ExperimentItem } from '@codex-mobile/protocol';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { experimentDelay } from '../src/hooks/useExperimentSource';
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
  return renderToStaticMarkup(<ExperimentRows sources={[{ data, loading }]} choose={() => {}} />);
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
    expect(percent).not.toContain('experiment-percent');
    const steps = view([{ ...detected, progressUnit: '步', current: 47 }]);
    expect(steps).toContain('47 步');
    expect(steps).not.toMatch(/<progress|47 \/|%/);
  });

  it('shows measured ratios and only displays 100% at the actual finish', () => {
    const counter = (current: number) => view([{ ...detected, current, total: 10000, progressUnit: '步' }]);
    expect(counter(4790)).toContain('47.9%');
    expect(counter(9999)).toContain('99.9%');
    expect(counter(10000)).toContain('100%');
    expect(counter(1)).toContain('&lt; 0.1%');
    expect(counter(0)).toContain('0%');
    expect(counter(10001)).not.toMatch(/<progress|%/);
  });

  it('never treats observed process counts as progress or enables controls on inferred records', () => {
    const html = view([{ ...detected, state: 'running', actions: ['pause'], target: 'b'.repeat(64) },
      { ...detected, id: 'b'.repeat(32), title: '进程组', kind: 'observed', current: 4, total: 8,
        detail: '在场 4 · 原登记 8' }]);
    expect(html).toContain('暂无可核实进度');
    expect(html).toContain('<summary>进程详情</summary>');
    expect(html).toContain('<h2>原登记进程 · 核验详情</h2>');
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

function snapshot(row: ExperimentItem, stale = false) {
  const data: ExperimentInventory = {
    ok: true, source: row.source, checkedAt: Date.now(), available: true, incomplete: false, message: '', rows: [row],
  };
  return { data, loading: false, stale };
}

describe('unified experiment view', () => {
  it('puts issues first, groups machines by project, folds inactive runs and hides technical detail', () => {
    const local = snapshot({ ...detected, projectTitle: '项目全称', displayTitle: '训练对照', title: 'run_original', purpose: '检查结果' });
    local.data.rows.push({ ...detected, projectTitle: '项目全称', title: '暂停项', state: 'externalPaused' },
      { ...detected, projectTitle: '项目全称', title: '已完成项', state: 'completed', active: false });
    const remote = snapshot({ ...detected, projectTitle: '项目全称', source: 'remote', title: '核对项', state: 'unverified' });
    const html = renderToStaticMarkup(<ExperimentRows sources={[local, remote]} choose={() => {}} />);
    expect(html.match(/<h2>项目全称/g)).toHaveLength(1);
    expect(html).toContain('本机 · 进程在场');
    expect(html).toContain('远端 · 进程在场');
    expect(html.indexOf('核对项')).toBeLessThan(html.indexOf('训练对照'));
    expect(html).toContain('用途待识别');
    expect(html).toMatch(/训练对照.*检查结果.*<details[^>]*>.*run_original/);
    expect(html).toMatch(/<summary>已暂停 · 1<\/summary>.*暂停项.*<summary>已结束 · 1<\/summary>.*已完成项/);
  });

  it('attaches only uniquely matched helpers to a run on the same host', () => {
    const main = { ...detected, title: 'train · v1' };
    const helper = { ...detected, helper: true, parentTitle: 'train', title: '检查脚本' };
    expect(view([main, helper])).toMatch(/进程详情 · 辅助 1<\/summary>.*检查脚本/);
    expect(view([main, helper, { ...main, title: 'train · v2' }])).toContain('辅助程序 · 1');
    expect(view([main, { ...helper, source: 'remote' }])).toContain('辅助程序 · 1');
    expect(view([{ ...main, project: '甲' }, helper])).toContain('辅助程序 · 1');
  });

  it('retains stale rows read-only and preserves independently checked controls', () => {
    const row: ExperimentItem = { ...detected, kind: 'cooperative', state: 'running', actions: ['end'], target: 'b'.repeat(64) };
    const sources = [snapshot(row, true), snapshot({ ...row, source: 'remote' })];
    const html = renderToStaticMarkup(<ExperimentRows sources={sources} choose={() => {}} />);
    expect(html).toContain('本机 · 待核实');
    expect(html.match(/结束实验/g)).toHaveLength(1);
    const paused = snapshot({ ...row, state: 'paused', actions: ['resume'] }, true);
    const old = renderToStaticMarkup(<ExperimentRows sources={[paused]} choose={() => {}} />);
    expect(old).toContain('已暂停 · 1 · 待核实');
    expect(old).not.toContain('<button');
  });

  it('does not schedule automatic checks for an empty, inactive, suspended or unavailable scheduler', () => {
    const row: ExperimentItem = { ...detected, source: 'fleet', kind: 'fleet', state: 'running' };
    const { data } = snapshot(row);
    expect(experimentDelay('fleet', data)).toBe(60);
    expect(experimentDelay('fleet', data, true)).toBe(0);
    expect(experimentDelay('fleet', { ...data, rows: [] })).toBe(0);
    for (const state of ['closed', 'finished', 'cancelled', 'paused', 'blocked', 'pending']) {
      expect(experimentDelay('fleet', snapshot({ ...row, state }).data)).toBe(0);
    }
    expect(experimentDelay('local', snapshot(detected).data)).toBe(5);
    expect(experimentDelay('remote', snapshot({ ...detected, source: 'remote', state: 'externalPaused' }).data)).toBe(30);
    expect(experimentDelay('remote', undefined, true)).toBe(60);
  });
});
