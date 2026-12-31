import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MessageBubble } from '../src/components/MessageBubble';
import { itemToMessage } from '../src/hooks/remote-message-items';

it('shows the end of assistant prose including diffs and very long lines', () => {
  for (const text of ['diff --git a/x b/x\n+line\n', '长'.repeat(40000)]) {
    const message = itemToMessage({ id: 'a', type: 'agentMessage', text: text + '回答末尾' }, 't', 'turn', 0)!;
    const html = renderToStaticMarkup(<MessageBubble message={{ ...message, collapsible: true }} />);
    expect(html).toContain('回答末尾');
    expect(html).not.toContain('显示下一页');
  }
});

it('begins reading focused historical answers without an expand button', () => {
  const roveDetail = { key: 'a'.repeat(64), bytes: 300000 };
  const message = itemToMessage({ id: 'a', type: 'agentMessage', text: '预览', roveDetail }, 't', 'turn', 0)!;
  const html = renderToStaticMarkup(<MessageBubble message={message} focused />);
  expect(html).toContain('正在加载');
  expect(html).not.toContain('加载完整内容');
});
