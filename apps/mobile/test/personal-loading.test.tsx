import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MailReplyDigest } from '../src/components/MailFocus';
import { TodoScreen } from '../src/components/TodoScreen';
import { TrainingReview } from '../src/components/TrainingReview';

const endpoint = { serverUrl: 'https://example.invalid', pairingToken: 'fixture' };
const noop = () => {};

it('keeps the mail digest in place without asserting a zero before the tasks arrive', () => {
  const html = renderToStaticMarkup(<MailReplyDigest endpoint={endpoint} snapshot={{}} now={new Date()} onOpen={noop} />);
  expect(html).toContain('mail-digest-status');
  expect(html).toContain('今日待回复');
  expect(html).not.toContain('0 封');
});

it('does not show an empty agenda or put the mail list before the local week', () => {
  const render = (filter: 'pending' | 'review') => renderToStaticMarkup(
    <TodoScreen filter={filter} mailConfig={endpoint} canLoadMail mailRevision={0}
      onFilter={noop} onBack={noop} onOpenMail={noop} />,
  );
  const pending = render('pending');
  expect(pending).toContain('正在读取本机待办');
  expect(pending).not.toMatch(/还没有个人待办|aria-label="邮件待办"/);
  expect(render('review')).toContain('正在读取邮件待办');
});

it('preserves the profile row above training statistics during the first read', () => {
  const html = renderToStaticMarkup(<TrainingReview today="2026-12-31" history={[]} />);
  expect(html).toContain('training-profile-heading');
  expect(html.indexOf('training-profile-heading')).toBeLessThan(html.indexOf('training-review-overview'));
  expect(html).not.toContain('设置训练目标');
});
