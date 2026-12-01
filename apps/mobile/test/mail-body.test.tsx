import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { MailBodyText } from '../src/components/MailBodyText';

test('shortens a bare URL without losing the query or consuming surrounding punctuation', () => {
  const address = 'https://example.com/read/notes(v2)?token=' + 'x'.repeat(220) + '&lang=zh';
  const html = renderToStaticMarkup(<MailBodyText text={`请打开（${address}）。`} />);
  expect(html).toContain(`href="${address.replace('&', '&amp;')}"`);
  expect(html).toContain('>example.com<svg');
  expect(html).toContain('</a>）。');
  expect(html).toContain('rel="noopener noreferrer"');
});

test('renders named and unnamed links from HTML-derived and translated text', () => {
  const html = renderToStaticMarkup(<MailBodyText text={
    '[查看 [论文]](<https://example.com/notes(v2)>)\n<https://example.org/help>\nwww.example.net/update'
  } />);
  expect(html).toContain('href="https://example.com/notes(v2)"');
  expect(html).toContain('aria-label="查看 [论文]（example.com）"');
  expect(html).toContain('href="https://example.org/help"');
  expect(html).toContain('href="https://www.example.net/update"');
});

test('leaves unsafe destinations and markup as text', () => {
  const html = renderToStaticMarkup(<MailBodyText text={
    '[继续](javascript:alert(1)) https://user:secret@example.com <img src=x onerror=alert(1)>'
  } />);
  expect(html).not.toContain('<a');
  expect(html).not.toContain('<img');
  expect(html).toContain('&lt;img');
});
