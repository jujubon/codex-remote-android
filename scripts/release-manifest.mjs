import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [, , version, minimumHost] = process.argv;
if (![version, minimumHost].every(v => /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v))) {
  throw new Error('Expected release version and minimum Windows version.');
}
const assets = [];
for (const name of ['Codex-Remote-' + version + '.apk', 'Codex-Remote-Windows-' + version + '.zip']) {
  const file = resolve('dist', name);
  const size = (await stat(file)).size;
  if (!size || size > (name.endsWith('.apk') ? 100 : 150) * 1024 * 1024) throw new Error('Unexpected size of ' + name);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  assets.push({ name, size, state: 'uploaded', digest: 'sha256:' + hash.digest('hex') });
}
const metadata = { tag_name: 'v' + version, body: '<!-- codex-remote:min-host=' + minimumHost + ' -->', assets };
await writeFile(resolve('dist', 'RoveDock-release.json'), JSON.stringify(metadata, null, 2) + '\n');
await writeFile(resolve('dist', 'SHA256SUMS-' + version + '.txt'),
  assets.map(asset => asset.digest.slice(7) + '  ' + asset.name + '\n').join(''));
