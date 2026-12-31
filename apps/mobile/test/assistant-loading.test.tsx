import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { ConversationHub } from '../src/components/ConversationHub';
import { TaskCenter } from '../src/components/TaskCenter';
import { AssistantDesktopAction } from '../src/components/AssistantDesktopAction';
import { emptyHub } from '../src/lib/conversationHub';

const props = {
  scope: 'fixture', threads: [], messages: {}, attention: {}, connected: true,
  onOpen: vi.fn(), onClose: vi.fn(),
};

test('a pending provider cannot cause a false no-results or no-bookmarks state', () => {
  for (const filter of ['all', 'saved'] as const) {
    const position = { current: { ...emptyHub(), assistant: 'copilot' as const, filter } };
    const pending = renderToStaticMarkup(<ConversationHub {...props} position={position} copilotPending />);
    expect(pending).toContain('正在读取对话');
    expect(pending).not.toMatch(/0 个对话|0 条收藏|暂无收藏|没有匹配结果/);
    const ready = renderToStaticMarkup(<ConversationHub {...props} position={position} copilot={[]} />);
    expect(ready).toContain(filter === 'saved' ? '暂无收藏' : '没有匹配结果');
  }
});

test('only the relevant source delays empty results and task counts', () => {
  const position = { current: { ...emptyHub(), assistant: 'codex' as const } };
  const independent = renderToStaticMarkup(<ConversationHub {...props} position={position} copilotPending />);
  expect(independent).toContain('没有匹配结果');
  const pending = renderToStaticMarkup(<TaskCenter {...props} providerScope="" events={[]} position={position} indexPending />);
  expect(pending).toContain('正在读取');
  expect(pending).not.toContain('暂无符合条件的任务');
});

test('the initial desktop action sheet does not advertise an unverified window operation', () => {
  const html = renderToStaticMarkup(<AssistantDesktopAction assistant="codex" connected
    config={{ serverUrl: 'https://example.invalid', pairingToken: 'fixture' }} />);
  const body = html.slice(html.indexOf('assistant-desktop-sheet'));
  expect(body).toContain('正在确认桌面状态');
  expect(body).not.toMatch(/启动<|关闭桌面</);
});
