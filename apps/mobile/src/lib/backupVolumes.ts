// The manifest lives inside the authenticated last volume. Earlier volumes stay
// individually readable, including when the user has only one surviving file.
export type Volume = { batch: string; index: number; previous?: string[] };
const hash = /^[a-f0-9]{64}$/;
export function parseVolume(value: Volume) {
  if (!value || typeof value.batch !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.batch)
      || !Number.isSafeInteger(value.index) || value.index < 1 || value.index > 10501 ||
      (value.previous !== undefined && (!Array.isArray(value.previous) || value.previous.length !== value.index - 1 ||
        value.previous.some(v => typeof v !== 'string' || !hash.test(v))))) throw Error('分卷清单无法识别。');
}

export async function fileDigest(text: string) {
  const value = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(value)].map(n => n.toString(16).padStart(2, '0')).join('');
}

type Checked = { volume?: Volume; digest: string; createdAt: number };
export function checkVolumes(parts: Checked[]) {
  if (!parts.length) throw Error('请选择加密备份。');
  const first = parts[0]!;
  if (!first.volume && parts.length === 1) return { legacy: true, partial: false, message: '旧版单卷校验通过，无法判断是否还有其他分卷。' };
  let last: Volume | undefined;
  const found = new Map<number,string>();
  for (const item of parts) {
    const volume = item.volume;
    if (!volume || volume.batch !== first.volume?.batch || item.createdAt !== first.createdAt)
      throw Error('所选文件来自不同备份，请按同一批次选择。');
    parseVolume(volume);
    if (found.has(volume.index)) throw Error('重复选择了第 ' + volume.index + ' 卷。');
    if (volume.previous) {
      if (last) throw Error('存在多个末卷，请核对备份批次。');
      last = volume;
    }
    found.set(volume.index, item.digest);
  }
  if (!last?.previous) return { partial: true, message: '未选择末卷。已校验所选文件，无法确认整套备份是否齐全。' };
  for (const [index, digest] of found) {
    if (index > last.index || (index < last.index && last.previous[index - 1] !== digest))
      throw Error('第 ' + index + ' 卷与加密清单不符，请重新选择。');
  }
  const missing = last.previous.flatMap((_,i) => found.has(i+1) ? [] : [i+1]);
  return missing.length
    ? { partial: true, message: '共 ' + last.index + ' 卷，缺少第 ' + missing.slice(0,20).join('、') + (missing.length > 20 ? ' 等' : '') + ' 卷。' }
    : { partial: false, message: '全套 ' + last.index + ' 卷完整，文件和加密清单校验通过。' };
}
