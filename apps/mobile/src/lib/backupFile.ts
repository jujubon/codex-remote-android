export const maxBackupBytes = 8_000_000;
const iterations = 600_000;
const encoder = new TextEncoder();
const invalid = () => new Error('备份格式不受支持，或者文件已损坏。');

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function fromBase64(value: unknown, length?: number) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw invalid();
  const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
  if (length !== undefined && bytes.length !== length) throw invalid();
  return bytes;
}

function toBase64(bytes: Uint8Array) {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(chunks.join(''));
}

async function keyFor(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptBackup(backup: unknown, password: string, format: string): Promise<string> {
  if (password.length < 8 || password.length > 200) throw new Error('请输入 8–200 个字符的备份口令。');
  const clear = encoder.encode(JSON.stringify(backup));
  if (clear.length > maxBackupBytes * .74) throw new Error('数据过大，请分批导出。');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFor(password, salt);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(format + ':1') }, key, clear);
  return JSON.stringify({ format, version: 1, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(new Uint8Array(ciphertext)) });
}

export async function decryptBackup(file: string, password: string, format: string): Promise<unknown> {
  if (file.length > maxBackupBytes || !password || password.length > 200) throw invalid();
  try {
    const backup = object(JSON.parse(file));
    if (backup.format !== format || backup.version !== 1) throw invalid();
    const salt = fromBase64(backup.salt, 16);
    const iv = fromBase64(backup.iv, 12);
    const encrypted = fromBase64(backup.data);
    const key = await keyFor(password, salt);
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(format + ':1') }, key, encrypted);
    return JSON.parse(new TextDecoder().decode(clear));
  } catch { throw new Error('无法打开备份，请核对口令和文件。'); }
}
