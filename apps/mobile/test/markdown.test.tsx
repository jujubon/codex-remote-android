import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Markdown, stripDesktopDirectives } from '../src/components/Markdown';
import { heartbeatSummary } from '../src/lib/heartbeat';

it('renders heading, multiline and inline math without consuming adjacent prose', () => {
  const content = String.raw`## 关于删除 \(R_{\text{current}}\)
现在的公式
\[
c_{\mathrm{aug}}=c_{\mathrm{obs}}+
\beta [R_a-\max(R_{\mathrm{now}},R_d)]_+
\]
改成 $R_d$，**保留 \(x_1\)**。
$$
\frac{1}{2}
$$`;
  const html = renderToStaticMarkup(<Markdown content={content} />);
  expect(html.match(/class="katex"/g)).toHaveLength(5);
  expect(html.match(/math-block/g)).toHaveLength(2);
  expect(html).toContain('改成');
  expect(html).toContain('<msub>');
});

it('keeps code, prices, untrusted commands and unfinished math safe', () => {
  const text = '`$x$`\n\n```tex\n\\[a_b\\]\n```\n价格 $5 和 $7\n\\(\\href{javascript:alert(1)}{link}\\)\n\\[\n\\unknown{';
  const html = renderToStaticMarkup(<Markdown content={text} />);
  expect(html).toContain('<code>$x$</code>');
  expect(html).toContain('价格 $5 和 $7');
  expect(html).toContain('\\unknown{');
  expect(html).not.toContain('href="javascript:');
});

it('extracts only complete heartbeat envelopes and never treats examples as tasks', () => {
  const task = '<heartbeat>\n<automation_id>demo</automation_id>\n<decision>DONT_NOTIFY</decision>\n<message>已核验。\n无需操作。</message>\n</heartbeat>';
  expect(heartbeatSummary(task)).toEqual({ notify: false, text: '已核验。\n无需操作。' });
  expect(heartbeatSummary(task.replace('DONT_NOTIFY', 'NOTIFY'))?.notify).toBe(true);
  expect(heartbeatSummary('示例\n' + task)).toBeUndefined();
  expect(heartbeatSummary(task.slice(0, -12), true)?.text).not.toContain('automation_id');
});

const directive = '::created-thread{threadId="12345678-1234-4678-9234-123456789abc"}';

it('displays local file labels without creating clickable local file links', () => {
  const content = '[启动脚本](D:/Code/dist/Start-Tunnel.cmd) [配置](</D:/My Folder/start.ps1:3>) [文档](https://example.com/docs)';
  const html = renderToStaticMarkup(<Markdown content={content} />);
  expect(html).toContain('<code>启动脚本</code>');
  expect(html).toContain('<code>配置</code>');
  expect(html).toContain('href="https://example.com/docs"');
  expect(html).not.toContain('D:/');
});

it('hides Desktop markers in assistant prose and preserves literal examples in code', () => {
  const html = renderToStaticMarkup(<Markdown content={`已创建会话\n${directive}\n接着聊\n\n\`\`\`text\n${directive}\n\`\`\``} hideDesktopDirectives />);
  expect(html).toContain('已创建会话');
  expect(html).toContain('接着聊');
  expect(html.match(/::created-thread/g)).toHaveLength(1);
  expect(renderToStaticMarkup(<Markdown content={directive} />)).toContain('::created-thread');
});

it('copies assistant Markdown with link targets and code, excluding hidden Desktop markers', () => {
  const link = '[文档](https://example.com/docs)';
  const code = `\`\`\`text\n${directive}\n\`\`\``;
  expect(stripDesktopDirectives(`${directive}\r\n${link}\r\n\r\n${code}\r\n${directive}`)).toBe(`${link}\n\n${code}`);
  expect(stripDesktopDirectives(directive)).toBe('');
});
