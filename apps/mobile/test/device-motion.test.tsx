import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { beaconState, ConnectionBeacon, ConnectionIllustration } from '../src/components/ConnectionBeacon';
import { TaskSignal, confirmedTransition, createTaskObservations } from '../src/components/TaskSignal';
import { HomeNav } from '../src/components/HomeNav';
import { sheetReleaseFrames, sheetShade } from '../src/hooks/useSheetDrag';

describe('device feedback', () => {
  it('draws the lamp only while connected and distinguishes a search from an outage', () => {
    expect(beaconState('connected')).toBe('lit');
    for (const phase of ['idle','error','offline'] as const) expect(beaconState(phase)).toBe('unlit');
    for (const phase of ['connecting','reconnecting'] as const) expect(beaconState(phase)).toBe('search');
    for (const phase of ['connected','reconnecting','offline'] as const) {
      const svg = renderToStaticMarkup(<ConnectionBeacon phase={phase} />);
      expect(svg).toContain('aria-hidden="true"');
      expect(svg.includes('harbor-flash')).toBe(phase === 'connected');
    }
  });

  it('keeps the selected landscape across signal changes, with just one connected light', () => {
    for (const scene of ['forest','lake','night','custom','classic'] as const) {
      const motif = scene === 'forest' || scene === 'lake' ? scene : 'lighthouse';
      for (const state of ['lit','search','unlit'] as const) {
        const svg = renderToStaticMarkup(<ConnectionIllustration scene={scene} state={state} />);
        expect(svg).toContain(`data-motif="${motif}"`);
        expect(svg).toContain(`data-signal="${state}"`);
        expect(svg.match(/class="harbor-flash"/g) ?? []).toHaveLength(state === 'lit' ? 1 : 0);
        expect(svg.includes('stroke="var(--amber)"')).toBe(state === 'search');
        expect(svg.includes('url(#')).toBe(true);
        expect(svg).not.toMatch(/<(?:animate|image)\b/);
      }
    }
  });

  it('requires a connected transition with a completion record from the current run', () => {
    const active = { kind: 'active' as const, online: true, started: 100, completion: 90 };
    const completed = { kind: 'completed' as const, online: true, started: 110, completion: 110 };
    expect(confirmedTransition(active, completed)).toBe(true);
    expect(confirmedTransition(completed, completed)).toBe(false);
    expect(confirmedTransition({ ...active, online: false }, completed)).toBe(false);
    for (const wrong of [{ online: false }, { completion: 99 }, { completion: NaN }, { kind: 'issue' as const }])
      expect(confirmedTransition(active, { ...completed, ...wrong })).toBe(false);
    const observe = createTaskObservations();
    expect(observe('a', active)).toBe(false);
    expect(observe('a', { ...active, completion: 110 })).toBe(false);
    expect(observe('b', completed)).toBe(false);
    expect(observe('a', completed)).toBe(true);
    expect(observe('a', completed)).toBe(false);
    expect(observe('a', { ...active, completion: 110 })).toBe(false);
    expect(observe('a', completed)).toBe(false);
    expect(renderToStaticMarkup(<TaskSignal id="a" observe={observe} {...completed} />)).not.toContain('data-finished');
  });

  it('keeps one selected destination and the existing assistant grouping', () => {
    for (const page of ['codex','copilot','antigravity'] as const) {
      const nav = renderToStaticMarkup(<HomeNav page={page} onNavigate={vi.fn()} />);
      expect(nav).toContain('--nav-index:1');
      expect(nav.match(/aria-current="page"/g)).toHaveLength(1);
    }
  });

  it('clamps backdrop progress, preserves upward resistance and settles completely', () => {
    expect([-50, 0, 100, 400, 500].map(offset => sheetShade(offset, 400))).toEqual([1, 1, .75, 0, 0]);
    for (const velocity of [-3, 0, 2]) {
      const frames = sheetReleaseFrames(80, velocity);
      expect(frames[0]?.transform).toContain('80px');
      expect(frames.at(-1)?.transform).toBe('translate3d(0, 0px, 0)');
    }
  });
});
