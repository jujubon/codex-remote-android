import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// A cloud sync conflict can leave a valid-looking dist/ next to missing sources.
// Check the selected tree before building. Never rename or remove conflict copies.
const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../', import.meta.url));
const required = [
  'apps/mobile/src/App.tsx', 'apps/mobile/android/app/build.gradle', 'apps/server/src/index.ts',
  'apps/server/src/config.ts', 'packages/protocol/src/index.ts', 'windows/Start-CodexMobile.ps1',
];
const missing = required.filter(file => !existsSync(resolve(root, file)));
const conflictDirs = ['apps', 'packages', 'apps/mobile', 'apps/server', 'packages/protocol', 'apps/mobile/android'];
const conflicts = conflictDirs.flatMap(dir => {
  const path = resolve(root, dir);
  return existsSync(path) ? readdirSync(path).filter(name =>
    /^(?:mobile|server|protocol|app|src|android|package|tsconfig)\(\d+\)(?:\.json)?$/.test(name)
  ).map(name => dir + '/' + name) : [];
});
if (existsSync(resolve(root, '.git'))) {
  const deleted = execFileSync('git', ['ls-files', '--deleted', '-z', '--', 'apps', 'packages', 'windows'],
    { cwd: root, windowsHide: true, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (deleted.length) console.error('Missing tracked files:', deleted.length);
  if (deleted.length) process.exitCode = 1;
}
if (missing.length || conflicts.length) {
  console.error('Check the source tree before packaging. Missing:', missing, 'Possible sync copies:', conflicts);
  process.exitCode = 1;
}
