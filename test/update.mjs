// Self-update, end to end, with real executables and a fake GitHub releases API.
// Builds v0.1.0 and v0.2.0 with a throwaway signing key (slow: ~30s), so it is not part of `npm test`.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'review-update-'));
const PORT = 4784;
const API_PORT = 4785;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (name) => console.log(`- ${name}`);

// ---- throwaway keys: the "release" key and an attacker's key ----
const pair = () => crypto.generateKeyPairSync('ed25519');
const release = pair();
const attacker = pair();
const publicKeyFile = path.join(work, 'public.pem');
fs.writeFileSync(publicKeyFile, release.publicKey.export({ type: 'spki', format: 'pem' }));
const sign = (bytes, key) => crypto.sign(null, bytes, key.privateKey).toString('base64');

function build(version) {
  const out = path.join(work, `build-${version}`);
  const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], {
    env: { ...process.env, REVIEW_BUILD_VERSION: version, REVIEW_BUILD_OUT: out, REVIEW_UPDATE_PUBLIC_KEY_FILE: publicKeyFile },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, `build ${version} failed:\n${result.stdout}\n${result.stderr}`);
  return path.join(out, 'review-hub.exe');
}

console.log('Building 0.1.0 and 0.2.0 ...');
const oldBuild = build('0.1.0');
const newBuild = build('0.2.0');
const newBytes = fs.readFileSync(newBuild);

// ---- fake GitHub releases API ----
let feed = { mode: 'good' }; // good | tampered | none
const server = http.createServer((req, res) => {
  const base = `http://127.0.0.1:${API_PORT}`;
  if (req.url === '/repos/Hydhen/task-me/releases/latest') {
    if (feed.mode === 'none') {
      res.writeHead(404);
      return res.end('{}');
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({
      tag_name: 'v0.2.0',
      assets: [
        { name: 'review-hub-win-x64.exe', browser_download_url: `${base}/dl/exe`, url: `${base}/dl/exe` },
        { name: 'review-hub-win-x64.exe.sig', browser_download_url: `${base}/dl/sig`, url: `${base}/dl/sig` },
      ],
    }));
  }
  if (req.url === '/dl/exe') {
    res.writeHead(200);
    return res.end(newBytes);
  }
  if (req.url === '/dl/sig') {
    res.writeHead(200);
    return res.end(sign(newBytes, feed.mode === 'tampered' ? attacker : release));
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(API_PORT, '127.0.0.1', r));

const baseEnv = {
  ...process.env,
  REVIEW_PORT: String(PORT),
  REVIEW_DATA_DIR: path.join(work, 'data'),
  REVIEW_UPDATE_API: `http://127.0.0.1:${API_PORT}`,
  REVIEW_HEADLESS: '1',
  REVIEW_TRAY: '0',
};
const health = () => fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.json(), () => null);
// Async on purpose: the fake release server lives in this process, so its event loop must keep running.
const run = (exe, ...args) =>
  new Promise((resolve) => {
    const child = spawn(exe, args, { env: baseEnv, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
const install = (name, source = oldBuild) => {
  const dir = path.join(work, name);
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'review-hub.exe');
  fs.copyFileSync(source, exe);
  return exe;
};
async function until(label, check, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `Timed out waiting for: ${label}`);
    await sleep(150);
  }
}
async function stopDaemon() {
  await fetch(`http://127.0.0.1:${PORT}/api/restart`, { method: 'POST' }).catch(() => {});
  await until('daemon stopped', async () => !(await health()), 10_000).catch(() => {});
}

let failed = false;
try {
  step('update installs a newer, correctly signed release');
  feed = { mode: 'good' };
  const a = install('a');
  assert.equal((await run(a, 'version')).stdout.trim(), '0.1.0');
  const updated = (await run(a, 'update'));
  assert.equal(updated.status, 0, updated.stderr);
  assert.match(updated.stdout, /Updated v0\.1\.0 -> v0\.2\.0/);
  assert.equal((await run(a, 'version')).stdout.trim(), '0.2.0', 'the exe on disk should now be 0.2.0');
  assert.ok(fs.existsSync(path.join(path.dirname(a), 'review-hub.old.exe')), 'the previous exe is kept aside');
  assert.ok(!fs.existsSync(path.join(path.dirname(a), 'review-hub.new.exe')), 'no download leftovers');

  step('a signature from another key is refused and nothing changes');
  feed = { mode: 'tampered' };
  const b = install('b');
  const refused = (await run(b, 'update'));
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Signature check failed/);
  assert.equal((await run(b, 'version')).stdout.trim(), '0.1.0');
  assert.deepEqual(fs.readdirSync(path.dirname(b)), ['review-hub.exe'], 'no stray files after a refused update');

  step('no release published yet (404) is not an error');
  feed = { mode: 'none' };
  const c = install('c');
  const none = (await run(c, 'update'));
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /Up to date/);

  step('already on the latest version');
  feed = { mode: 'good' };
  assert.match((await run(newBuild, 'update')).stdout, /Up to date/);

  step('the daemon updates itself in the background and exits when idle');
  const d = install('d');
  const daemon = spawn(d, ['daemon'], { env: { ...baseEnv, REVIEW_UPDATE_DELAY_MS: '200' }, stdio: 'ignore', windowsHide: true });
  const exited = new Promise((resolve) => daemon.once('exit', resolve));
  await Promise.race([exited, sleep(30_000).then(() => assert.fail('daemon did not exit after updating'))]);
  assert.equal((await run(d, 'version')).stdout.trim(), '0.2.0');

  step('the next call starts the new version of the daemon');
  assert.equal((await health()), null, 'old daemon is gone');
  assert.equal((await run(d, 'list')).status, 0);
  assert.equal((await health()).version, '0.2.0');
  await stopDaemon();

  step('a newer program replaces an older daemon that is still running');
  const oldExe = install('old');
  const newExe = install('new', newBuild);
  const oldDaemon = spawn(oldExe, ['daemon'], { env: { ...baseEnv, REVIEW_AUTO_UPDATE: '0' }, stdio: 'ignore', windowsHide: true });
  await until('old daemon up', async () => (await health())?.version === '0.1.0');
  assert.equal((await run(newExe, 'list')).status, 0);
  assert.equal((await health()).version, '0.2.0', 'daemon should have been replaced');
  oldDaemon.kill();
  await stopDaemon();

  step('starting a Claude session (MCP) makes a running daemon check for updates, without stopping it');
  const launchExe = install('launch');
  const launchDaemon = spawn(launchExe, ['daemon'], { env: { ...baseEnv, REVIEW_UPDATE_DELAY_MS: '3600000' }, stdio: 'ignore', windowsHide: true });
  await until('daemon up', async () => (await health())?.version === '0.1.0');
  assert.equal((await health()).update.ready, null, 'nothing installed yet: its own timer is far away');
  const session = spawn(launchExe, ['mcp'], { env: baseEnv, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  await until('update installed because a session started', async () => (await health())?.update?.ready === '0.2.0');
  assert.equal((await health()).version, '0.1.0', 'the daemon keeps running (a human may be using it)');
  assert.equal((await run(launchExe, 'version')).stdout.trim(), '0.2.0', 'the exe on disk is the new one');
  session.kill();
  launchDaemon.kill();
  await stopDaemon();

  step('with a tray, a background update restarts the daemon on the new version instead of quitting');
  const trayLog = path.join(work, 'tray.log');
  const trayCommands = path.join(work, 'tray-commands.log');
  const trayEnv = { ...baseEnv, REVIEW_TRAY: '1', REVIEW_TRAY_COMMAND: JSON.stringify([process.execPath, path.join(root, 'test', 'fixtures', 'fake-tray.mjs')]), FAKE_TRAY_LOG: trayLog, FAKE_TRAY_COMMANDS: trayCommands };
  const trayLines = () => (fs.existsSync(trayLog) ? fs.readFileSync(trayLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const t = install('tray');
  spawn(t, ['daemon'], { env: { ...trayEnv, REVIEW_UPDATE_DELAY_MS: '200' }, stdio: 'ignore', windowsHide: true });
  const relaunched = await until('daemon relaunched on 0.2.0', async () => {
    const h = await health();
    return h?.version === '0.2.0' && h.tray && h;
  }, 60_000);
  assert.ok(relaunched.pid);
  assert.equal(trayLines().filter((m) => m.type === 'started').length, 2, 'the icon came back with the new daemon');
  await stopDaemon();

  step('the tray menu offers the installed update and restarting from it runs the new version');
  fs.rmSync(trayLog, { force: true });
  const menuExe = install('menu');
  spawn(menuExe, ['daemon'], { env: { ...trayEnv, REVIEW_UPDATE_DELAY_MS: '3600000' }, stdio: 'ignore', windowsHide: true });
  const before = await until('daemon with tray', async () => (await health())?.version === '0.1.0' && (await health())?.tray && (await health()));
  const lastTrayState = () => trayLines().filter((m) => m.type === 'state').at(-1);
  assert.equal(lastTrayState().updateLabel, 'Check for updates');
  fs.appendFileSync(trayCommands, `${JSON.stringify({ type: 'click', id: 'check' })}\n`);
  await until('menu shows the update', () => lastTrayState()?.updateLabel === 'Restart to update to v0.2.0' && lastTrayState(), 60_000);
  assert.equal(lastTrayState().updateId, 'restart');
  assert.equal((await health()).version, '0.1.0', 'still the old daemon until the user restarts it');
  fs.appendFileSync(trayCommands, `${JSON.stringify({ type: 'click', id: 'restart' })}\n`);
  const after = await until('daemon restarted on 0.2.0', async () => (await health())?.version === '0.2.0' && (await health())?.tray && (await health()), 60_000);
  assert.notEqual(after.pid, before.pid);
  await stopDaemon();

  console.log('\nAll update checks passed');
} catch (err) {
  failed = true;
  console.error('\nFAILED:', err.message);
  console.error(err.stack);
} finally {
  await stopDaemon();
  server.close();
  await sleep(500);
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    /* an exe may still be exiting; leftovers in %TEMP% must not fail the run */
  }
  process.exit(failed ? 1 : 0);
}
