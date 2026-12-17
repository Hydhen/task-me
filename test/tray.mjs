// The tray icon: the real PowerShell helper (protocol and menu), the daemon's side of it (state, Open, Restart, Quit)
// driven by a scripted stand-in for the helper, and a daemon with the real helper that must clean up after itself.
//   node test/tray.mjs                                   from source
//   REVIEW_EXE=build/review-hub.exe node test/tray.mjs   against the packaged exe
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4786;
const CDP_PORT = 9229;
const hub = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exe = process.env.REVIEW_EXE ? path.resolve(process.env.REVIEW_EXE) : null;
console.log(exe ? `Testing packaged exe: ${exe}` : 'Testing from source');

if (process.platform !== 'win32') {
  console.log('The tray is Windows-only; nothing to test here.');
  process.exit(0);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'review-tray-'));
const step = (name) => console.log(`- ${name}`);
const until = async (what, fn, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
};

// ---------------------------------------------------------------- 1. the real helper
step('real helper: starts, shows the menu, relays clicks, follows state, cleans up when stdin closes');
process.env.REVIEW_DATA_DIR = path.join(work, 'helper-data');
const { launchHelper } = await import(pathToFileURL(path.join(root, 'src', 'tray.js')).href);
const heard = [];
let exited = false;
const helper = launchHelper({ onMessage: (m) => heard.push(m), onExit: () => (exited = true) });
await until('helper ready', () => heard.some((m) => m.type === 'ready'), 45_000);
const ask = async (message, type) => {
  const before = heard.length;
  helper.send(message);
  return until(`${type} reply`, () => heard.slice(before).find((m) => m.type === type), 10_000);
};

helper.send({ type: 'state', status: 'Review hub v1.2.3 - 2 waiting for you', tooltip: 'Review hub - 2 waiting', pending: 0, updateLabel: 'Check for updates (café)', updateId: 'check', updateEnabled: true });
await sleep(400);
let menu = await ask({ type: 'dump' }, 'menu');
assert.equal(menu.header, 'Review hub v1.2.3 - 2 waiting for you');
assert.equal(menu.tooltip, 'Review hub - 2 waiting');
assert.equal(menu.update, 'Check for updates (café)', 'non-ASCII text survives the round trip');
// The mark follows the taskbar theme: white on a dark taskbar, black on a light one.
const themeValue = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'SystemUsesLightTheme'], { windowsHide: true, encoding: 'utf8' }).stdout.match(/0x([0-9a-f]+)/i)?.[1];
assert.equal(path.basename(menu.icon), themeValue === '1' ? 'tray-black.ico' : 'tray-white.ico', 'the icon matches the taskbar theme');
assert.deepEqual(menu.items.filter(Boolean), ['Review hub v1.2.3 - 2 waiting for you', 'Open dashboard', 'Restart', 'Check for updates (café)', 'Quit']);

helper.send({ type: 'state', status: 's', tooltip: 'x'.repeat(100), pending: 0, updateLabel: 'Restart to update to v2.0.0', updateId: 'restart', updateEnabled: false });
await sleep(400);
menu = await ask({ type: 'dump' }, 'menu');
assert.equal(menu.tooltip.length, 63, 'tooltips are cut to the 63 characters Windows allows');
assert.equal(menu.updateEnabled, false);

// A message the helper cannot handle must neither raise a dialog nor take the icon down: it is logged and ignored.
helper.send({ type: 'state', status: 's', tooltip: 't', pending: 'not a number', updateLabel: 'x', updateId: 'check', updateEnabled: true });
await sleep(400);
assert.ok((await ask({ type: 'dump' }, 'menu')).items.length > 0, 'the helper still answers after a bad message');
assert.equal(exited, false);

const press = async (id) => {
  const before = heard.length;
  helper.send({ type: 'click', id });
  return until(`click ${id}`, () => heard.slice(before).find((m) => m.type === 'click'), 10_000);
};
assert.equal((await press('open')).id, 'open');
assert.equal((await press('restart')).id, 'restart');
let disabledClick = false;
const before = heard.length;
helper.send({ type: 'click', id: 'check' });
await sleep(600);
disabledClick = heard.slice(before).some((m) => m.type === 'click');
assert.equal(disabledClick, false, 'a disabled item does nothing');
helper.send({ type: 'state', status: 's', tooltip: 't', pending: 0, updateLabel: 'Restart to update to v2.0.0', updateId: 'restart', updateEnabled: true });
await sleep(400);
assert.equal((await press('check')).id, 'restart', 'the update item reports the action the daemon last asked for');
helper.send({ type: 'state', status: 's', tooltip: 't', pending: 0, updateLabel: 'Check for updates', updateId: 'check', updateEnabled: true });
await sleep(400);
assert.equal((await press('check')).id, 'check');
assert.equal((await press('quit')).id, 'quit');

helper.stop();
await until('helper exits when its stdin closes', () => exited, 10_000);
const lingering = () => spawnSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${path.basename(work)}*tray.ps1*' }).Count`], { windowsHide: true, encoding: 'utf8' }).stdout.trim();
assert.equal(lingering(), '0', 'no helper process is left behind');

// ---------------------------------------------------------------- 2. the daemon with a stand-in helper
const fake = path.join(root, 'test', 'fixtures', 'fake-tray.mjs');
const log = path.join(work, 'tray.log');
const commands = path.join(work, 'tray-commands.log');
const received = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const lastState = () => received().filter((m) => m.type === 'state').at(-1);
const click = (id) => fs.appendFileSync(commands, `${JSON.stringify({ type: 'click', id })}\n`);

const baseEnv = {
  ...process.env,
  REVIEW_PORT: String(PORT),
  REVIEW_CDP_PORT: String(CDP_PORT),
  REVIEW_DATA_DIR: path.join(work, 'data'),
  REVIEW_HEADLESS: '1',
  REVIEW_AUTO_UPDATE: '0',
  REVIEW_TRAY: '1',
};
const startDaemon = (env) => (exe ? spawn(exe, ['daemon'], { env, stdio: 'ignore', windowsHide: true }) : spawn(process.execPath, [path.join(root, 'src', 'cli.js'), 'daemon'], { env, stdio: 'ignore', windowsHide: true }));
const health = () => fetch(`${hub}/api/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json(), () => null);
const api = async (method, route, body) => {
  const res = await fetch(hub + route, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  assert.ok(res.ok, `${method} ${route} -> ${res.status}`);
  return res.json();
};
const closeEdge = async () => {
  try {
    const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await sleep(500);
  } catch {
    /* Edge never started */
  }
};
const stopDaemon = async () => {
  const h = await health();
  if (h?.pid) try { process.kill(h.pid); } catch { /* already gone */ }
};

try {
  step('daemon: shows an icon with its status and keeps it current');
  startDaemon({ ...baseEnv, REVIEW_TRAY_COMMAND: JSON.stringify([process.execPath, fake]), FAKE_TRAY_LOG: log, FAKE_TRAY_COMMANDS: commands });
  const first = await until('daemon with tray', async () => (await health())?.tray && (await health()));
  const state = await until('first state', lastState);
  assert.match(state.status, /^Review hub v\S+ - nothing waiting$/);
  assert.equal(state.tooltip, 'Review hub');
  assert.equal(state.pending, 0);
  if (!exe) assert.equal(state.updateEnabled, false, 'from source there is nothing to update');
  await api('POST', '/api/reviews', { title: 'Tray test', checklist: ['x'], open: false });
  const busy = await until('state with a pending review', () => lastState()?.pending === 1 && lastState());
  assert.equal(busy.tooltip, 'Review hub - 1 waiting for you');
  assert.match(busy.status, /1 waiting for you/);

  step('left click opens the dashboard');
  click('open');
  await until('dashboard window', async () => {
    const targets = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json(), () => []);
    return targets.some((t) => t.url === `${hub}/`);
  });

  step('restart: the daemon comes back as a new process, with its reviews and its icon');
  click('restart');
  const second = await until('new daemon', async () => {
    const h = await health();
    return h?.tray && h.pid !== first.pid && h;
  });
  assert.equal((await api('GET', '/api/reviews')).length, 1, 'reviews survive');
  assert.equal(received().filter((m) => m.type === 'started').length, 2, 'a new helper started with the new daemon');
  await until('old helper gone', () => received().filter((m) => m.type === 'started').length === 2); // (its stdin closed with the old daemon)

  step('quit: the daemon stops and stays stopped');
  click('quit');
  await until('daemon stopped', async () => !(await health()));
  await sleep(2500);
  assert.equal(await health(), null, 'nothing restarts it');
  assert.ok(second.pid);

  // ------------------------------------------------------------ 3. the daemon with the real helper
  step('real helper with the daemon: icon starts, and no helper process outlives the daemon');
  await closeEdge();
  startDaemon(baseEnv);
  const real = await until('daemon with the real tray', async () => (await health())?.tray && (await health()), 60_000);
  assert.equal(lingering(), '1', 'one helper process while the daemon runs');
  await api('POST', '/api/restart', {});
  await until('daemon exited', async () => !(await health()));
  await until('helper process gone', () => lingering() === '0', 15_000);
  assert.ok(real.pid);
} finally {
  await stopDaemon();
  await closeEdge();
  await sleep(500);
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    /* Edge may still hold profile files for a moment; leftovers in %TEMP% must not fail the run */
  }
}
console.log('\nAll tray checks passed');
