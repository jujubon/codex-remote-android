import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Composer, type ReviewDraftMemory } from '../src/components/Composer';
import { CopilotScreen, copilotEntry, retryCopilotRead } from '../src/components/CopilotScreen';
import { CopilotSession } from '../src/hooks/useCopilotSession';
import { copilotBookmarkScope } from '../src/lib/messageBookmarks';

afterEach(() => vi.unstubAllGlobals());

const cached = {
  account: { state: 'connected' as const, login: 'previous-user' },
  threads: [{ id: 'old', title: 'previous-title', updatedAt: 1 }],
  quotas: [{ id: 'chat', remaining: 72, unlimited: false }],
};
const oldRoute = new CopilotSession({ serverUrl: 'https://old.test', pairingToken: 'old' });
oldRoute.reset(cached.account);
oldRoute.update(cached.account.login, () => cached);
const props = {
  config: { serverUrl: 'https://example.test', pairingToken: 'fixture' }, phase: 'connected' as const, phaseDetail: '',
  pairedDevice: false, projects: [], onChangeAssistant: vi.fn(), onReconnect: vi.fn(), onConversation: vi.fn(),
  session: oldRoute, manageConversations: true, allowAttachments: true,
};

describe('Copilot connection and message scope', () => {
  it('does not render cached identity, conversations or quotas before verifying this connection', () => {
    const html = renderToStaticMarkup(<CopilotScreen {...props} />);
    expect(html).toContain('正在读取 Copilot 状态');
    expect(html).not.toMatch(/previous-user|previous-title|72%/);
  });

  it('blocks a local snapshot while reconnecting or paired as a secondary device', () => {
    const current = new CopilotSession(props.config);
    current.reset(cached.account);
    current.update(cached.account.login, () => cached);
    const offline = renderToStaticMarkup(<CopilotScreen {...props} session={current} phase="connecting" />);
    expect(offline).not.toMatch(/previous-user|previous-title|72%/);
    const secondary = renderToStaticMarkup(<CopilotScreen {...props} session={current} pairedDevice />);
    expect(secondary).not.toMatch(/previous-user|previous-title|72%/);
  });

  it('never falls back to the old ordinary draft while a review is awaiting login confirmation', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'old-ordinary-draft' });
    const html = renderToStaticMarkup(<CopilotScreen {...props} conversationId="new"
      reviewDraft={{ login: 'previous-user', text: 'private-review', id: 'handoff' }} />);
    expect(html).toContain('正在核对 Copilot 账号');
    expect(html).not.toMatch(/previous-user|old-ordinary-draft|private-review|composer-input/);
  });

  it('only permits message jumps to the same verified host and account', () => {
    const focus = copilotBookmarkScope('host-a', 'Alice');
    expect(copilotEntry('host-a', 'alice', focus).canFocus).toBe(true);
    expect(copilotEntry('host-a', undefined, focus).canFocus).toBe(false);
    expect(copilotEntry('host-a', 'alice').canFocus).toBe(false);
    expect(copilotEntry('host-a', 'bob', focus)).toMatchObject({ mismatch: true, canFocus: false });
    expect(copilotEntry('host-b', 'alice', focus)).toMatchObject({ mismatch: true, canFocus: false });
    expect(copilotEntry('host-a', 'bob', undefined, 'alice').mismatch).toBe(true);
  });

  it('stops polling permanently unavailable conversations and caps transient retries', () => {
    for (const reason of ['找不到这段 Copilot 对话。', '请先连接 GitHub Copilot。', 'Copilot 账号已变化。', '配对令牌失效']) {
      expect(retryCopilotRead(reason, 1)).toBe(false);
    }
    expect(retryCopilotRead('网络连接中断', 1)).toBe(true);
    expect(retryCopilotRead('网络连接中断', 3)).toBe(false);
  });
});

it('keeps empty and edited review text in memory without reading or changing a regular draft', () => {
  const storage = { getItem: vi.fn(() => 'ordinary-message'), setItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  const render = (reviewMemory?: ReviewDraftMemory) => renderToStaticMarkup(<Composer draftKey="test"
    reviewMemory={reviewMemory} connected assistantName="Copilot" allowAttachments={false}
    running={false} canInterrupt={false} skills={[]} models={[]} onClearInboxFile={() => {}}
    onInterrupt={() => {}} loadInboxPreview={vi.fn()} onSend={vi.fn()} />);
  const memory = { current: { text: 'review-only' } };
  expect(render(memory)).toContain('review-only');
  memory.current.text = '';
  expect(render(memory)).not.toMatch(/ordinary-message|review-only/);
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(render()).toContain('ordinary-message');
});
