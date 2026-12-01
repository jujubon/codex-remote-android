import { memo, type ReactNode } from 'react';
import { ExternalLinkIcon } from './Icons';

const mailLinks = /!?\[((?:[^\[\]\r\n]|\[[^\[\]\r\n]*\]){0,300})\]\((?:<(https?:\/\/[^\s<>]+)>|(https?:\/\/(?:[^\s()<>"“”‘’。，、；：！？《》【】（）]|\([^()\s]*\))+))\)|<(https?:\/\/[^\s<>]+)>|((?:https?:\/\/|www\.)[^\s<>"“”‘’。，、；：！？《》【】（）]+)/gi;

function bareDestination(text: string) {
  let parentheses = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '(') parentheses++;
    if (text[index] === ')' && --parentheses < 0) {
      text = text.slice(0, index);
      break;
    }
  }
  return text.replace(/[.,;:!?\]}]+$/, '');
}

function webDestination(value: string): URL | undefined {
  if (/[\s\\]/.test(value)) return;
  const address = /^www\./i.test(value) ? 'https://' + value : value;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
  if (typeof window !== 'undefined' && url.origin === window.location.origin) return;
  return url;
}

export const MailBodyText = memo(function MailBodyText({ text }: { text: string }) {
  const result: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(mailLinks)) {
    const [whole, caption, wrapped, markdown, enclosed, bare] = match;
    const rawUrl = wrapped ?? markdown ?? enclosed ?? bareDestination(bare ?? '');
    const destination = webDestination(rawUrl);
    if (!destination) continue;
    const start = match.index;
    result.push(text.slice(offset, start));
    // Link captions can be supplied by the sender, so also expose the actual host.
    const hostname = destination.hostname;
    const label = caption?.trim() || hostname;
    result.push(<a className="mail-body-link" key={start} href={destination.href}
      target="_blank" rel="noopener noreferrer" title={destination.href}
      aria-label={label === hostname ? undefined : label + '（' + hostname + '）'}>
      {label}<ExternalLinkIcon />
    </a>);
    if (bare) result.push(bare.slice(rawUrl.length));
    offset = start + whole.length;
  }
  result.push(text.slice(offset));
  return <>{result}</>;
});
