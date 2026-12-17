import { memo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';

// Only KaTeX output is inserted as HTML. The original message and errors stay React text.
export const MessageMath = memo(function MessageMath({ tex, display = false }: { tex: string; display?: boolean }) {
  if (tex.length > 8192) return <code>{tex}</code>;
  try {
    const html = katex.renderToString(tex, {
      displayMode: display, throwOnError: true, trust: false, strict: 'ignore',
      maxExpand: 500, maxSize: 12, output: 'htmlAndMathml',
    });
    return <span className={display ? 'message-math math-block' : 'message-math'} dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return <code>{tex}</code>;
  }
});
