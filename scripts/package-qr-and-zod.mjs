import { cp } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Skip only these dependencies' test trees. Keep their runtime entries, types and notices.
const modules = fileURLToPath(new URL('../node_modules/', import.meta.url));
for (const name of ['qrcode-generator', 'zod']) {
  const source = join(modules, name);
  await cp(source, join(process.argv[2], name), {
    recursive: true,
    filter(path) {
      const file = relative(source, path).split(sep).join('/');
      return name === 'zod' ? !/^src\/.*\/tests$/.test(file) : file !== 'test' && file !== 'experiment';
    },
  });
}
