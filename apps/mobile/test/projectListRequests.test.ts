import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initialProjectList, ProjectListRequests } from '../src/lib/projectListRequests';

const rows = [{ name: '桌面项目', path: 'D:/Workspace' }];
function setup() {
  let state = initialProjectList;
  const requests = new ProjectListRequests(update => { state = { ...state, ...update }; });
  const send = vi.fn((_message: { type: 'projects.list'; requestId: string }) => true);
  const refresh = () => {
    requests.refresh(send);
    return send.mock.calls.at(-1)![0].requestId;
  };
  return { requests, send, refresh, current: () => state };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('coalesces repeated open/refresh while pending, then accepts exactly one correlated reply', () => {
  const { requests, send, refresh, current } = setup();
  expect(current().projectListState).toBe('idle');
  const requestId = refresh();
  expect(refresh()).toBe(requestId);
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'projects.list', requestId });
  requests.receive({ type: 'projects', projects: [] });
  requests.receive({ type: 'projects', requestId: 'projects_old', projects: [] });
  expect(current().projectListState).toBe('loading');
  requests.receive({ type: 'projects', requestId, projects: rows });
  requests.receive({ type: 'projects', requestId, projects: [] });
  requests.fail(requestId, 'late error');
  vi.runAllTimers();
  expect(current()).toEqual({ projectListState: 'ready', projectStatus: '', desktopProjects: rows });
});

it('keeps labels during refresh and after timeout, never retries automatically or accepts an expired request', () => {
  const { requests, send, refresh, current } = setup();
  requests.receive({ type: 'projects', requestId: refresh(), projects: rows });
  const expired = refresh();
  expect(current()).toMatchObject({ projectListState: 'loading', desktopProjects: rows });
  vi.advanceTimersByTime(20_000);
  expect(current()).toMatchObject({ projectListState: 'error', desktopProjects: rows });
  expect(current().projectStatus).toContain('重试');
  expect(send).toHaveBeenCalledTimes(2);
  const requestId = refresh();
  expect(requestId).not.toBe(expired);
  requests.fail(expired, 'stale error');
  requests.receive({ type: 'projects', requestId: expired, projects: [] });
  expect(current().projectListState).toBe('loading');
  requests.receive({ type: 'projects', requestId, projects: [] });
  expect(current()).toMatchObject({ projectListState: 'ready', desktopProjects: [] });
  expect(current().projectStatus).toContain('还没有');
  expect(vi.getTimerCount()).toBe(0);
});

it('invalidates pending work on transport changes and clears display data on host or access changes', () => {
  const { requests, refresh, current } = setup();
  requests.receive({ type: 'projects', requestId: refresh(), projects: rows });
  const old = refresh();
  requests.reset();
  expect(current()).toEqual({ projectListState: 'idle', projectStatus: '', desktopProjects: rows });
  const next = refresh();
  requests.receive({ type: 'projects', requestId: old, projects: [] });
  expect(current().projectListState).toBe('loading');
  requests.reset(true);
  requests.receive({ type: 'projects', requestId: next, projects: rows });
  expect(current()).toEqual(initialProjectList);
  expect(vi.getTimerCount()).toBe(0);
});

it('handles immediate failure, server rejection and malformed lists without blocking retries', () => {
  const { requests, refresh, current } = setup();
  requests.refresh(() => false);
  expect(current().projectListState).toBe('error');
  requests.refresh(() => { throw new Error('socket closed'); });
  expect(current().projectListState).toBe('error');
  requests.fail(refresh(), '读取失败');
  expect(current().projectStatus).toBe('读取失败');
  requests.receive({ type: 'projects', requestId: refresh(), projects: [null!] });
  expect(current().projectListState).toBe('error');
  requests.receive({ type: 'projects', requestId: refresh(), projects: rows });
  expect(current().desktopProjects).toEqual(rows);
  expect(vi.getTimerCount()).toBe(0);
});

it('checks the wall clock after background suspension and ignores replies after cleanup', () => {
  const { requests, refresh, current } = setup();
  const requestId = refresh();
  vi.setSystemTime(Date.now() + 30_000);
  requests.receive({ type: 'projects', requestId, projects: rows });
  expect(current().projectListState).toBe('error');
  const next = refresh();
  const before = current();
  requests.cancel();
  requests.receive({ type: 'projects', requestId: next, projects: rows });
  expect(current()).toBe(before);
  expect(vi.getTimerCount()).toBe(0);
});
