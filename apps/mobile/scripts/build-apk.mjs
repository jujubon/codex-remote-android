import { access, cp, mkdir, readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = 'debug';
const task = 'assembleDebug';
const source = path.join(root, 'android', 'app', 'build', 'outputs', 'apk', mode, 'app-debug.apk');
const outputDir = path.join(root, 'artifacts');
const gradleConfig = await readFile(path.join(root, 'android/app/build.gradle'), 'utf8');
const version = gradleConfig.match(/^\s*versionName\s+["'](\d+\.\d+\.\d+)["']/m)?.[1];
if (!version) throw new Error('Missing Android versionName');
const destination = path.join(outputDir, `codex-mobile-remote-${mode}.apk`);
const versionedDestination = path.join(outputDir, `codex-mobile-remote-v${version}-${mode}.apk`);
const buildEnv = { ...process.env };
const defaultAndroidSdk = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Android', 'Sdk')
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Android', 'sdk') : path.join(os.homedir(), 'Android', 'Sdk');
const defaultJavaHome = '/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home';
if (!buildEnv.ANDROID_HOME) buildEnv.ANDROID_HOME = buildEnv.ANDROID_SDK_ROOT || defaultAndroidSdk;
if (process.platform === 'win32' && buildEnv.GRADLE_USER_HOME) {
  // Gradle rejects temporary files under a junction if it compares the two spellings.
  buildEnv.GRADLE_USER_HOME = await realpath(buildEnv.GRADLE_USER_HOME).catch(() => buildEnv.GRADLE_USER_HOME);
}
if (!buildEnv.ANDROID_SDK_ROOT) buildEnv.ANDROID_SDK_ROOT = buildEnv.ANDROID_HOME;
if (!buildEnv.JAVA_HOME && process.platform === 'darwin') {
  try {
    await access(defaultJavaHome);
    buildEnv.JAVA_HOME = defaultJavaHome;
  } catch {}
}

function run(command, args, cwd = root) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', shell: false, env: buildEnv });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

await run(process.execPath, [path.resolve(root, '../../scripts/check-workspace.mjs')]);
if (process.env.npm_execpath) await run(process.execPath, [process.env.npm_execpath, 'run', 'build']);
else if (process.platform === 'win32') throw new Error('Use npm.cmd run android:apk to build the APK.');
else await run('npm', ['run', 'build']);
const capDir = path.dirname(createRequire(import.meta.url).resolve('@capacitor/cli/package.json'));
await run(process.execPath, [path.join(capDir, 'bin/capacitor'), 'sync', 'android']);
await run(process.execPath, [path.join(root, 'scripts', 'fix-capacitor-workspace-paths.mjs')]);
const android = path.join(root, 'android');
if (process.platform === 'win32') {
  await run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'gradlew.bat', task], android);
} else await run('./gradlew', [task], android);
await mkdir(outputDir, { recursive: true });
await cp(source, destination);
await cp(source, versionedDestination);
console.log(`\nAPK: ${destination}`);
console.log(`Versioned APK: ${versionedDestination}`);
