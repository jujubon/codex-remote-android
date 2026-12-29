import { describe, expect, it } from 'vitest';
import type { ExperimentInventory, ExperimentItem } from '@codex-mobile/protocol';
import { canSelect, confirmedExperiment, submissionStatus } from '../src/lib/experimentControl';

const row: ExperimentItem = {
  source: 'local', id: '1'.repeat(32), target: 'a'.repeat(64), kind: 'cooperative',
  title: 'example', project: 'test', active: true, state: 'running', current: 0, total: 8,
  badge: '运行中', detail: '0 / 8', advice: '核实', held: false, actions: ['hold', 'end', 'pause'],
};
const data: ExperimentInventory = { ok: true, source: 'local', rows: [row], available: true,
  incomplete: false, checkedAt: 0, message: '' };
const sent = { id: row.id, receipt: '9'.repeat(32), op: 'pause' as const, message: '已请求' };

describe('experiment controls', () => {
  it('sends only the selected operation, id and revision with explicit confirmation', () => {
    expect(confirmedExperiment(data, 'local', { row, op: 'pause' }, '')).toEqual({
      source: 'local', op: 'pause', id: row.id, target: row.target, confirmed: true,
    });
    expect(confirmedExperiment(data, 'local', { row, op: 'resume' }, '')).toBeUndefined();
  });
  it('requires the exact typed phrase to end an experiment', () => {
    const pick = { row, op: 'end' as const };
    for (const typed of ['', ' 结束', '结束实验']) expect(confirmedExperiment(data, 'local', pick, typed)).toBeUndefined();
    expect(confirmedExperiment(data, 'local', pick, '结束')).toMatchObject({ endConfirmation: '结束', confirmed: true });
  });
  it('rejects an old selection, a different origin or an unverified read', () => {
    expect(canSelect(data, row)).toBe(true);
    expect(canSelect({ ...data, incomplete: true }, row)).toBe(false);
    expect(canSelect({ ...data, available: false }, row)).toBe(false);
    expect(canSelect({ ...data, rows: [{ ...row }] }, row)).toBe(false);
    expect(confirmedExperiment(data, 'remote', { row, op: 'pause' }, '')).toBeUndefined();
  });
  it('disables pending, observed, expired and scheduler records', () => {
    for (const patch of [{ pending: '暂停' }, { kind: 'observed' as const }, { state: 'stale' }, { source: 'fleet' as const }, { target: '' }]) {
      const item = { ...row, ...patch };
      expect(canSelect({ ...data, rows: [item] }, item)).toBe(false);
    }
  });
  it('only acknowledges a matching run and receipt with an applied result', () => {
    expect(submissionStatus(undefined, sent)).toBe('已请求');
    for (const patch of [{ receipt: '3'.repeat(32) }, { id: '3'.repeat(32) }, { applied: false }]) {
      expect(submissionStatus({ ...data, rows: [{ ...row, receipt: sent.receipt, applied: true, ...patch }] }, sent)).not.toContain('已确认');
    }
    expect(submissionStatus({ ...data, rows: [{ ...row, receipt: sent.receipt, applied: true }] }, sent)).toContain('已确认');
  });
});
