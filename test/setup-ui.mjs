// The wizard as a person sees it: the real page in headless Edge (560 x 720) against the built exe, with
// LOCALAPPDATA, APPDATA and the "Apps & features" key redirected to throwaway ones.
//   npm run build && npm run test:setup-ui
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exeSource = path.resolve(process.env.REVIEW_EXE ?? path.join(root, 'build', 'review-hub.exe'));
assert.ok(fs.existsSync(exeSource), `Build first: ${exeSource} does not exist`);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'review-setup-ui-'));
const CDP_PORT = 9235;
const regKey = `ReviewHubUiTest${Date.now()}`;
const regPath = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${regKey}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (name) => console.log(`- ${name}`);
const until = async (label, check, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `Timed out waiting for: ${label}`);
    await sleep(150);
  }
};

const downloaded = path.join(work, 'Downloads', 'review-hub-win-x64.exe');
fs.mkdirSync(path.dirname(downloaded), { recursive: true });
fs.copyFileSync(exeSource, downloaded);
const version = spawnSync(downloaded, ['version'], { windowsHide: true, encoding: 'utf8' }).stdout.trim();

/** A sandbox: its own LOCALAPPDATA / APPDATA. `appData` can be a file to make the shortcut step fail for real. */
function sandbox(name, { appDataIsFile = false } = {}) {
  const local = path.join(work, name, 'Local');
  const roaming = path.join(work, name, 'Roaming');
  fs.mkdirSync(local, { recursive: true });
  fs.mkdirSync(path.dirname(roaming), { recursive: true });
  if (appDataIsFile) fs.writeFileSync(roaming, 'not a folder');
  const env = {
    ...process.env,
    LOCALAPPDATA: local,
    APPDATA: roaming,
    REVIEW_UNINSTALL_KEY: regKey,
    REVIEW_CLAUDE_COMMAND: 'claude-that-is-not-installed',
    REVIEW_SETUP_NO_WINDOW: '1',
    REVIEW_PORT: '4787',
    REVIEW_AUTO_UPDATE: '0',
    REVIEW_TRAY: '0',
  };
  delete env.REVIEW_DATA_DIR;
  return { env, local, installed: path.join(local, 'review-hub', 'review-hub.exe') };
}

// ---- headless Edge, one page, driven over CDP
const profile = path.join(work, 'edge-profile');
const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, `--remote-debugging-port=${CDP_PORT}`, '--window-size=560,720', 'about:blank'], { stdio: 'ignore', windowsHide: true });
const target = await until('Edge', async () => (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json(), () => [])).find((t) => t.type === 'page'));
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let nextId = 0;
const waiting = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); });
const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
await cdp('Emulation.setDeviceMetricsOverride', { width: 560, height: 720, deviceScaleFactor: 1, mobile: false });
const press = (key, code, vk) => cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk }).then(() => cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }));
const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`);
const rows = () => evaluate(`JSON.stringify([...document.querySelectorAll('.steps .row')].map((r) => ({ text: r.querySelector('.line span:last-child').textContent, ok: r.querySelector('.icon').classList.contains('ok'), detail: r.querySelector('.detail')?.textContent ?? null })))`).then(JSON.parse);
const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const noScroll = async () => assert.deepEqual(JSON.parse(await evaluate(`JSON.stringify({ over: document.getElementById('app').scrollHeight - document.getElementById('app').clientHeight, wide: document.getElementById('app').scrollWidth - document.getElementById('app').clientWidth })`)), { over: 0, wide: 0 }, 'nothing scrolls or overflows');

/** Start a wizard from the "downloaded" exe and open its page. */
async function openWizard(box, args = ['setup']) {
  const child = spawn(downloaded, args, { env: box.env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const url = (await until('wizard url', () => out.match(/Setup: (\S+)/)))[1];
  await cdp('Page.navigate', { url });
  await until('page drawn', async () => (await evaluate("document.querySelector('#app .head, #app .result') !== null")) === true);
  return { exited, child };
}
const finished = async (wizard) => assert.equal(await Promise.race([wizard.exited, sleep(10_000).then(() => 'still running')]), 0, 'the wizard exits when it is closed');

let failure = null;
try {
  // ------------------------------------------------------------ install
  step('install: the first screen, with Claude Code missing');
  const a = sandbox('a');
  let wizard = await openWizard(a);
  assert.equal(await evaluate('document.title'), 'Review hub setup');
  assert.equal(await text('.head h1'), 'Review hub');
  assert.equal(await text('.head .chip'), `v${version}`);
  assert.equal(await text('.head .sub'), 'Set up on this computer');
  assert.equal(await evaluate("document.querySelector('.note') === null"), true, 'no "already installed" note on a fresh machine');
  assert.deepEqual(JSON.parse(await evaluate("JSON.stringify([...document.querySelectorAll('.paths .v')].map((e) => e.textContent))")), ['%LOCALAPPDATA%\\review-hub', '%LOCALAPPDATA%\\review-hub\\data'], 'paths shown with %LOCALAPPDATA%');
  assert.equal(await evaluate("(() => { const r = document.getElementById('register'); return r.disabled && !r.checked; })()"), true, 'register is off and disabled');
  assert.match(await text('.opt .warn'), /Claude Code wasn't found on this computer/);
  assert.equal(await evaluate("document.getElementById('shortcut').checked"), true);
  assert.equal(await text('#primary'), 'Install');
  assert.equal(await text('#secondary'), 'Cancel');
  assert.equal(await evaluate("[...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family).sort().join()"), 'Geist,Geist Mono', 'the bundled fonts load');
  assert.equal(await evaluate("document.querySelector('link[rel=icon]').getAttribute('href')"), '/static/setup-favicon.svg');
  await noScroll();

  step('Enter installs; the result lists exactly the steps that ran');
  await press('Enter', 'Enter', 13);
  await until('done screen', async () => (await text('.result h1')) !== null);
  assert.equal(await text('.result h1'), 'Review hub is installed');
  assert.equal(await text('.result .sub'), `Version ${version}`);
  assert.deepEqual((await rows()).map((r) => r.text), ['App copied to the install folder', 'Start Menu shortcut created', 'Added to Apps & features'], 'no Claude row: it was not registered');
  assert.ok((await rows()).every((r) => r.ok));
  assert.equal(await evaluate("document.querySelector('.note') === null"), true, 'no "new Claude Code session" note without registration');
  assert.equal(await evaluate("document.getElementById('primary').disabled"), false);
  assert.equal(await text('#primary'), 'Open Review hub');
  assert.ok(fs.existsSync(a.installed), 'the exe was copied');
  await noScroll();
  await click('#secondary');
  await finished(wizard);

  // ------------------------------------------------------------ reinstall, closed with Escape
  step('running it again shows the installed version and offers Reinstall; Escape cancels');
  wizard = await openWizard(a);
  assert.equal(await text('.note b'), `Already installed (v${version})`);
  assert.match(await text('.note span'), /^Reinstall replaces the app\. Your reviews and settings stay where they are\.$/);
  assert.equal(await text('#primary'), 'Reinstall');
  await press('Escape', 'Escape', 27);
  await finished(wizard);

  // ------------------------------------------------------------ a real failure
  step('a step that fails is reported with its detail, and the others still count');
  const b = sandbox('b', { appDataIsFile: true }); // the Start Menu folder cannot be created
  wizard = await openWizard(b);
  await click('#primary');
  await until('result', async () => (await text('.result h1')) !== null);
  assert.equal(await text('.result h1'), 'Installed, with 1 problem');
  const failedRows = await rows();
  assert.deepEqual(failedRows.map((r) => [r.text, r.ok]), [['App copied to the install folder', true], ['Could not create the Start Menu shortcut', false], ['Added to Apps & features', true]]);
  assert.ok(failedRows[1].detail && failedRows[1].detail.length > 0, 'the server detail is shown');
  assert.equal(await text('.advice'), 'Run setup again once the problem is fixed.');
  assert.equal(await evaluate("document.getElementById('primary').disabled"), false, 'the app was copied, so it can be opened');
  await noScroll();
  await click('#secondary');
  await finished(wizard);

  // ------------------------------------------------------------ uninstall
  step('uninstall: confirm screen, then a result with Close as the only button');
  wizard = await openWizard(a, ['setup', '--uninstall']);
  assert.equal(await text('.head h1'), 'Uninstall Review hub');
  assert.equal(await text('.head .sub'), 'Remove it from this computer');
  assert.equal(await evaluate("document.querySelectorAll('.will .row').length"), 4);
  assert.equal(await evaluate("document.getElementById('purge').checked"), false, 'data is kept unless asked');
  assert.equal(await text('#primary'), 'Uninstall');
  assert.equal(await evaluate("getComputedStyle(document.getElementById('primary')).backgroundColor"), 'rgb(242, 118, 107)', 'the destructive button is red');
  await noScroll();
  await click('#primary');
  await until('uninstalled', async () => (await text('.result h1')) !== null, 60_000);
  assert.equal(await text('.result h1'), 'Review hub is uninstalled');
  assert.ok((await rows()).every((r) => r.ok), JSON.stringify(await rows()));
  assert.equal(await evaluate("document.querySelectorAll('.footer .btn').length"), 1, 'only Close');
  await noScroll();
  await click('#secondary');
  await finished(wizard);
  await until('program files deleted', () => !fs.existsSync(a.installed), 20_000);
  assert.ok(spawnSync('reg', ['query', regPath], { windowsHide: true, encoding: 'utf8' }).status !== 0, 'the Apps & features entry is gone');
  // the failure sandbox installed too (same key): remove it the same way
  spawnSync(path.join(b.local, 'review-hub', 'review-hub.exe'), ['uninstall', '--yes'], { env: b.env, windowsHide: true, encoding: 'utf8', timeout: 60_000 });
} catch (err) {
  failure = err;
} finally {
  try { await cdp('Browser.close'); } catch { /* already closed */ }
  edge.kill();
  spawnSync('reg', ['delete', regPath, '/f'], { windowsHide: true, encoding: 'utf8' });
  await sleep(1500);
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 400 });
  } catch {
    /* an exe may still be exiting; leftovers in %TEMP% must not fail the run */
  }
}
if (failure) {
  console.error('\nFAILED:', failure.message);
  console.error(failure.stack);
  process.exit(1);
}
console.log('\nAll setup UI checks passed');
