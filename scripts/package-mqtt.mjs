import { build } from 'esbuild';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFile } from 'node:fs/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(process.argv[2], 'mqtt');
// Explicit named export for Node ESM's dynamic import of the bundled CJS package.
await build({
  stdin: { contents: 'exports.connect = require("mqtt").connect;', resolveDir: root },
  platform: 'node', target: 'node22', bundle: true, format: 'cjs', external: ['ws'],
  legalComments: 'linked', outfile: join(out, 'index.js'),
});
await copyFile(join(root, 'node_modules/mqtt/LICENSE.md'), join(out, 'LICENSE.md'));
