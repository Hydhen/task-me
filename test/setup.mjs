// The double-click wizard and uninstall, against the built exe. Everything is redirected to throwaway
// locations (LOCALAPPDATA, APPDATA, a unique "Apps & features" key), so it never touches a real install.
//   npm run build && npm run test:setup
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exeSource = path.resolve(process.env.REVIEW_EXE ?? path.join(root, 'build', 'review-hub.exe'));
assert.ok(fs.existsSync(exeSource), `Build first: ${exeSource} does not exist`);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'review-setup-'));
const localAppData = path.join(work, 'Local');
const appData = path.join(work, 'Roaming');
const regKey = `ReviewHubTest${Date.now()}`;
const regPath = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${regKey}`;
const env = {
  ...process.env,
  LOCALAPPDATA: localAppData,
  APPDATA: appData,
  REVIEW_UNINSTALL_KEY: regKey,
  REVIEW_CLAUDE_COMMAND: 'claude-that-is-not-installed',
  REVIEW_SETUP_NO_WINDOW: '1',
  REVIEW_PORT: '4786',
  REVIEW_AUTO_UPDATE: '0',
  REVIEW_TRAY: '0',
};
delete env.REVIEW_DATA_DIR;

const installDir = path.join(localAppData, 'review-hub');
const installed = path.join(installDir, 'review-hub.exe');
const shortcut = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Review hub.lnk');
const dataMarker = path.join(installDir, 'data', 'reviews', 'keep-me.txt');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (name) => console.log(`- ${name}`);
const regExists = () => spawnSync('reg', ['query', regPath], { windowsHide: true, encoding: 'utf8' }).status === 0;

async function until(label, check, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `Timed out waiting for: ${label}`);
    await sleep(200);
  }
}

// What the user downloaded
const downloads = path.join(work, 'Downloads');
fs.mkdirSync(downloads, { recursive: true });
const downloaded = path.join(downloads, 'review-hub-win-x64.exe');
fs.copyFileSync(exeSource, downloaded);

let failed = false;
try {
  step('double-click flow: the wizard starts and serves its page');
  const wizard = spawn(downloaded, ['setup'], { env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const exited = new Promise((resolve) => wizard.once('exit', resolve));
  let out = '';
  wizard.stdout.on('data', (d) => (out += d));
  const url = new URL((await until('wizard url', () => out.match(/Setup: (\S+)/)))[1]);
  const token = url.searchParams.get('t');
  const call = (route, body, headers = { 'x-setup-token': token }) =>
    fetch(`${url.origin}/api/${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });

  const page = await fetch(url.origin + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Review hub setup/);
  for (const [file, type] of [['setup.css', 'text/css; charset=utf-8'], ['setup-favicon.svg', 'image/svg+xml'], ['geist-variable.woff2', 'font/woff2'], ['geist-mono-variable.woff2', 'font/woff2']]) {
    const icon = await fetch(`${url.origin}/static/${file}`);
    assert.equal(icon.status, 200, file);
    assert.equal(icon.headers.get('content-type'), type);
  }
  assert.equal((await call('state', null, {})).status, 403, 'the API needs the secret from the URL');
  assert.equal((await call('state', null, { 'x-setup-token': 'wrong' })).status, 403);
  assert.equal((await fetch(`${url.origin}/api/state`, { headers: { 'x-setup-token': token, origin: 'https://evil.example' } })).status, 403, 'foreign origins are refused');

  step('state: fresh machine, Claude Code not found');
  const state = await (await call('state')).json();
  assert.equal(state.mode, 'install');
  assert.equal(state.installedVersion, null);
  assert.equal(state.claude, false);
  assert.equal(path.resolve(state.installDir).toLowerCase(), path.resolve(installDir).toLowerCase());

  step('install: copies the exe, adds a shortcut and an Apps & features entry');
  const run = await (await call('run', { register: false, shortcut: true })).json();
  assert.ok(run.ok, JSON.stringify(run.steps));
  assert.deepEqual(run.steps.map((s) => s.id), ['copy', 'shortcut', 'registry']);
  assert.ok(fs.existsSync(installed));
  assert.equal(spawnSync(installed, ['version'], { windowsHide: true, encoding: 'utf8' }).stdout.trim(), spawnSync(downloaded, ['version'], { windowsHide: true, encoding: 'utf8' }).stdout.trim());
  assert.ok(fs.existsSync(shortcut), 'Start Menu shortcut');
  const iconLocation = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject WScript.Shell).CreateShortcut('${shortcut}').IconLocation`], { windowsHide: true, encoding: 'utf8' }).stdout.trim();
  assert.equal(iconLocation.toLowerCase(), `${installed},0`.toLowerCase(), 'the shortcut shows the exe icon');
  const reg = spawnSync('reg', ['query', regPath], { windowsHide: true, encoding: 'utf8' }).stdout;
  assert.match(reg, /DisplayName\s+REG_SZ\s+Review hub/);
  assert.match(reg, /UninstallString\s+REG_SZ\s+".*review-hub\.exe" uninstall/);

  step('running the wizard again over an existing install replaces it');
  assert.equal((await (await call('state')).json()).installedVersion, state.version);
  const again = await (await call('run', { register: false, shortcut: false })).json();
  assert.ok(again.ok, JSON.stringify(again.steps));
  assert.ok(fs.readdirSync(installDir).some((f) => /^review-hub\.old-\d+\.exe$/.test(f)), 'the previous copy is moved aside');

  step('finishing closes the wizard');
  assert.equal((await call('finish', { open: false })).status, 200);
  assert.equal(await Promise.race([exited, sleep(10_000).then(() => 'still running')]), 0);

  step('uninstall keeps the reviews by default');
  fs.mkdirSync(path.dirname(dataMarker), { recursive: true });
  fs.writeFileSync(dataMarker, 'a review');
  const gone = spawnSync(installed, ['uninstall', '--yes'], { env, windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  assert.equal(gone.status, 0, gone.stdout + gone.stderr);
  await until('program files deleted', () => !fs.existsSync(installed));
  assert.ok(!fs.existsSync(shortcut), 'shortcut removed');
  assert.ok(!regExists(), 'Apps & features entry removed');
  assert.ok(fs.existsSync(dataMarker), 'reviews are kept');

  step('uninstall --purge deletes everything');
  fs.mkdirSync(installDir, { recursive: true });
  const installAgain = spawnSync(downloaded, ['install', '--no-register'], { env, windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  assert.equal(installAgain.status, 0, installAgain.stdout + installAgain.stderr);
  assert.ok(fs.existsSync(installed) && regExists());
  assert.equal(spawnSync(installed, ['uninstall', '--yes', '--purge'], { env, windowsHide: true, encoding: 'utf8', timeout: 60_000 }).status, 0);
  await until('install folder deleted', () => !fs.existsSync(installDir));
  assert.ok(!regExists());

  console.log('\nAll setup checks passed');
} catch (err) {
  failed = true;
  console.error('\nFAILED:', err.message);
  console.error(err.stack);
} finally {
  spawnSync('reg', ['delete', regPath, '/f'], { stdio: 'ignore', windowsHide: true });
  await sleep(500);
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    /* an exe may still be exiting */
  }
  process.exit(failed ? 1 : 0);
}
