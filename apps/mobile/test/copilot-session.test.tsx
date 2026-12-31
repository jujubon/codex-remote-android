import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopilotScreen } from '../src/components/CopilotScreen';
import { CopilotSession } from '../src/hooks/useCopilotSession';
import { deviceRequest } from '../src/lib/deviceTools';

vi.mock('../src/lib/deviceTools', async importOriginal => ({
  ...await importOriginal<typeof import('../src/lib/deviceTools')>(), deviceRequest: vi.fn(),
}));

const config = { serverUrl: 'https://fixture.test', pairingToken: 'fixture' };
const request = vi.mocked(deviceRequest);
const account = (login: string) => ({ state: 'connected', login });
const thread = (title: string) => ({ id: 'sample', title, project: 'Example', updatedAt: Date.now() });
const quota = (remaining: number) => ({ id: 'chat', unlimited: false, remaining });
function enqueue(login = 'alice', remaining = 72) {
  request.mockResolvedValueOnce(account(login))
    .mockResolvedValueOnce({ threads: [thread(login + '-title')] })
    .mockResolvedValueOnce({ quotas: [quota(remaining)] })
    .mockResolvedValueOnce(account(login));
}
function render(session: CopilotSession, conversationId?: string) {
  return renderToStaticMarkup(<CopilotScreen config={config} phase="connected" phaseDetail="" pairedDevice={false}
    session={session} projects={[]} onConversation={vi.fn()} onChangeAssistant={vi.fn()} onReconnect={vi.fn()}
    conversationId={conversationId} manageConversations allowAttachments />);
}

beforeEach(() => { request.mockReset(); });
afterEach(() => vi.useRealTimers());

describe('shared Copilot session', () => {
  it('shares the first verified read, and reuses the list directly when changing tabs', async () => {
    const session = new CopilotSession(config);
    enqueue();
    const home = session.read('overview');
    expect(session.read('overview')).toBe(home);
    expect(session.read('threads')).toBe(home);
    await home;
    expect(request.mock.calls.map(call => call[1])).toEqual([
      'copilot/status', 'copilot/threads', 'copilot/usage', 'copilot/status',
    ]);
    request.mockResolvedValueOnce(account('alice'));
    const checking = session.read('overview', true);
    const html = render(session);
    expect(html).toContain('alice-title');
    expect(html).toContain('72%');
    expect(html).not.toContain('正在读取 Copilot 状态');
    await checking;
    expect(request).toHaveBeenCalledTimes(5);
    expect(render(session, 'new')).toContain('正在核对 Copilot 账号');
    enqueue('alice', 61);
    await session.read('overview');
    expect(render(session)).toContain('61%');
  });

  it('checks a parked session before exposing it, without expiring the connected route itself', async () => {
    vi.useFakeTimers();
    const session = new CopilotSession(config);
    enqueue();
    await session.read('overview');
    vi.advanceTimersByTime(301_000);
    expect(render(session)).not.toMatch(/alice-title|72%/);
    enqueue('alice', 61);
    await session.read('overview', true);
    expect(render(session)).toContain('61%');
  });

  it('does not publish data from a login that changed during a read', async () => {
    const session = new CopilotSession(config);
    const published: string[] = [];
    session.subscribe(() => { published.push(JSON.stringify(session.snapshot())); });
    request.mockResolvedValueOnce(account('alice'))
      .mockResolvedValueOnce({ threads: [thread('alice-title')] }).mockResolvedValueOnce({ quotas: [quota(72)] })
      .mockResolvedValueOnce(account('bob'))
      .mockResolvedValueOnce({ threads: [thread('bob-title')] }).mockResolvedValueOnce({ quotas: [quota(31)] })
      .mockResolvedValueOnce(account('bob'));
    await session.read('overview');
    expect(published.join(' ')).not.toMatch(/alice-title|"remaining":72/);
    expect(render(session)).toContain('bob-title');
    expect(render(session)).toContain('31%');
  });

  it('drops a stale response after disconnect even if the URL is unchanged', async () => {
    const session = new CopilotSession(config);
    let resolve!: (value: unknown) => void;
    request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const read = session.read('overview');
    session.reset({ state: 'signedOut' });
    resolve(account('alice'));
    await read;
    expect(request).toHaveBeenCalledTimes(1);
    expect(session.snapshot().overview).toEqual({ account: { state: 'signedOut' } });
    expect(new CopilotSession(config).snapshot().overview).toBeUndefined();
  });

  it('fails closed when a background identity check fails, then recovers with the right account', async () => {
    const session = new CopilotSession(config);
    enqueue();
    await session.read('overview');
    request.mockRejectedValueOnce(new Error('offline'));
    await session.read('overview', true);
    expect(session.snapshot()).toMatchObject({ statusError: 'offline' });
    expect(session.snapshot().overview).toBeUndefined();
    enqueue('bob', 32);
    await session.read('overview');
    session.update('alice', data => ({ ...data, threads: [] }));
    expect(render(session)).toContain('bob-title');
    expect(render(session)).not.toContain('alice-title');
  });

  it('does not resurrect a deleted chat on a late list response', async () => {
    const session = new CopilotSession(config);
    enqueue();
    await session.read('overview');
    let resolve!: (value: unknown) => void;
    request.mockResolvedValueOnce(account('alice'))
      .mockReturnValueOnce(new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce({ quotas: [quota(34)] }).mockResolvedValueOnce(account('alice'));
    const read = session.read('overview');
    await Promise.resolve();
    session.update('alice', current => ({ ...current, threads: [] }));
    resolve({ threads: [thread('deleted')] });
    await read;
    expect(session.snapshot().overview).toMatchObject({ threads: [], quotas: [quota(34)] });
  });
});
