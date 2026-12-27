/** Standalone image blocks understood by the phone. Parsing does not authorize a download. */
export const markdownImageLine = /^!\[([^\]]*)\]\((?:<([^<>\n]+)>|([^\s)]+))\)\s*$/;
export const localFileTarget = /^(?:\/?[a-z]:[/\\]|\/(?!\/)|file:\/\/\/)/i;

export function localImagePath(target: string): string | undefined {
  if (!localFileTarget.test(target)) return;
  const path = target.replace(/^file:\/\//i, '').replace(/^\/(?=[a-z]:[/\\])/i, '');
  let decoded = path;
  try { decoded = decodeURI(path); } catch { /* Keep a literal host filename. */ }
  return /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i.test(decoded) ? decoded : undefined;
}
