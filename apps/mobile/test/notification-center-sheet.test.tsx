import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { NotificationCenterSheet } from '../src/components/NotificationCenterSheet';
import { NotificationCenterStore } from '../src/lib/notificationCenter';
import type { NotificationCenter } from '../src/hooks/useNotificationCenter';
import type { RemoteThread } from '../src/types/protocol';

function render(initialThreadId?: string) {
  const center: NotificationCenter = {
    events: [
      { threadId: 'one', id: 1, kind: 'approval', at: 3000, read: false },
      { threadId: 'two', id: 2, kind: 'input', at: 2000, read: false },
      { threadId: 'one', id: 3, kind: 'completed', at: 1000, read: true },
    ],
    preferences: [{ threadId: 'one', mode: 'pending' }],
    store: new NotificationCenterStore(null),
    unread: 2, turnIds: {}, set: vi.fn(), read: vi.fn(),
  };
  const threads = [{ id: 'one', title: '当前对话', preview: 'Private prompt' }] as RemoteThread[];
  const result = renderToStaticMarkup(<NotificationCenterSheet threads={threads} center={center} attention={{}}
    initialThreadId={initialThreadId} onOpenThread={vi.fn()} onClose={vi.fn()} />);
  expect(center.read).not.toHaveBeenCalled();
  expect(center.set).not.toHaveBeenCalled();
  return result;
}

it('shows one summary per conversation, never falling back to message text or archived identifiers', () => {
  const html = render();
  expect(html.match(/class="notice-group"/g)).toHaveLength(2);
  expect(html).toContain('2 条未读');
  expect(html).toContain('当前对话');
  expect(html).toContain('对话暂不可用');
  expect(html).not.toContain('Private prompt');
  expect(html).not.toContain('two');
});

it('opens directly to conversation settings and disables a one-turn choice without a confirmed turn', () => {
  const html = render('one');
  expect(html).toContain('此对话通知');
  expect(html).toContain('仅待处理');
  expect(html).toMatch(/aria-pressed="true"[^>]*><span><strong>仅待处理/);
  expect(html).toMatch(/disabled=""[^>]*><span><strong>仅本轮结束/);
  expect(html).toContain('静音一小时');
});
