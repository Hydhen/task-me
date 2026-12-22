// End-to-end: fixture app + daemon + real Edge (headless, throwaway profile). No human needed:
// the "user click" during element picking is a synthetic CDP mouse event.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4781;
const CDP_PORT = 9224;
const APP_PORT = 4799;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-e2e-'));
const hub = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Run against the packaged exe with REVIEW_EXE=build/review-hub.exe, otherwise from source.
const exe = process.env.REVIEW_EXE ? path.resolve(process.env.REVIEW_EXE) : null;
console.log(exe ? `Testing packaged exe: ${exe}` : 'Testing from source');
const launch = (subcommand, options) =>
  exe ? spawn(exe, [subcommand], { windowsHide: true, ...options }) : spawn(process.execPath, [path.join(root, 'src', 'cli.js'), subcommand], { windowsHide: true, ...options });

const env = {
  ...process.env,
  REVIEW_PORT: String(PORT),
  REVIEW_CDP_PORT: String(CDP_PORT),
  REVIEW_DATA_DIR: dataDir,
  REVIEW_HEADLESS: '1',
  REVIEW_AUTO_UPDATE: '0', // never reach out to GitHub from the e2e run
  REVIEW_TRAY: '0', // no notification-area icons from tests
};

const statusOf = async (method, route, body) =>
  (await fetch(hub + route, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })).status;

/** Evaluate expressions inside a page of the review profile (the review window), over its own CDP connection. */
async function openPage(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  const waiting = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); });
  let n = 1;
  return {
    evaluate: (expression) => new Promise((resolve) => {
      const i = n++;
      waiting.set(i, (m) => resolve(m.result?.result?.value));
      ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    }),
    close: () => ws.close(),
  };
}

const api = async (method, route, body) => {
  const res = await fetch(hub + route, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await res.json();
  assert.ok(res.ok, `${method} ${route} -> ${res.status} ${payload.error}`);
  return payload;
};

async function until(label, check, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `Timed out waiting for: ${label}`);
    await sleep(150);
  }
}

const step = (name) => console.log(`- ${name}`);

// Fixture app: a button, a console error, and a failing request.
const app = http.createServer((req, res) => {
  if (req.url === '/missing.json') {
    res.writeHead(404);
    return res.end('nope');
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<!doctype html><title>Fixture</title>
    <body style="margin:0;font:16px sans-serif">
      <h1>Fixture app</h1>
      <button id="save" style="margin:20px;padding:12px 24px;background:#0a6cff;color:#fff">Save changes</button>
      <script>console.error('boom from fixture'); fetch('/missing.json');</script>
    </body>`);
});
await new Promise((r) => app.listen(APP_PORT, '127.0.0.1', r));

const daemon = launch('daemon', { env, stdio: ['ignore', 'pipe', 'inherit'] });
let failed = false;

try {
  await until('daemon up', async () => fetch(`${hub}/api/health`).then((r) => r.ok, () => false));

  step('security: foreign Host and Origin are rejected');
  assert.equal((await fetch(`${hub}/api/reviews`, { headers: { origin: 'https://evil.example' } })).status, 403);

  step('create review opens windows and attaches to the app tab');
  const { id } = await api('POST', '/api/reviews', {
    title: 'ES-1 Save button',
    label: 'ES-1',
    brief: 'Check the **save** flow\n\n1. Open the page\n   - then click `Save`\n2. <img src=x onerror="window.__pwned=1">\n\n| a | b |\n|---|---|\n| 1 | 2 |',
    app_url: `http://127.0.0.1:${APP_PORT}/`,
    checklist: ['Button is visible', 'Apply the same remarks for the **\'aucune modification\'** and *actions* buttons'],
  });
  const review = await until('session attached', async () => {
    const r = await api('GET', `/api/reviews/${id}`);
    return r.runtime.attached && r;
  });
  const [itemA] = review.items;

  step('review window and app tab both exist in the review profile');
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  assert.ok(targets.some((t) => t.url === `${hub}/review/${id}`), 'review window missing');
  const appTarget = targets.find((t) => t.url.startsWith(`http://127.0.0.1:${APP_PORT}`));
  assert.ok(appTarget, 'app tab missing');

  step('markdown: brief and checklist render as formatted text, and raw HTML stays inert');
  const reviewTarget = targets.find((t) => t.url === `${hub}/review/${id}`);
  const viewer = await openPage(reviewTarget);
  const rendered = JSON.parse(await until('review page rendered', async () => {
    const value = await viewer.evaluate(`document.querySelectorAll('.item .text').length === 2 ? JSON.stringify({
      strong: [...document.querySelectorAll('.item .text strong')].map((e) => e.textContent),
      em: [...document.querySelectorAll('.item .text em')].map((e) => e.textContent),
      literal: document.querySelector('.item:nth-child(2) .text').textContent,
      briefStrong: document.querySelector('#brief strong')?.textContent,
      listItems: document.querySelectorAll('#brief ol > li').length,
      nested: document.querySelectorAll('#brief ol > li > ul > li code').length,
      table: document.querySelectorAll('#brief table td').length,
      injected: document.querySelectorAll('#brief img').length,
      pwned: window.__pwned === 1,
      windowTitle: document.title,
      heading: document.getElementById('title').textContent,
      chip: document.getElementById('label').textContent,
    }) : null`);
    return value;
  }));
  assert.deepEqual(rendered.strong, ["'aucune modification'"], 'bold item text');
  assert.deepEqual(rendered.em, ['actions']);
  assert.ok(!rendered.literal.includes('*'), 'no literal asterisks left');
  assert.equal(rendered.briefStrong, 'save');
  assert.equal(rendered.listItems, 2, 'ordered list');
  assert.equal(rendered.nested, 1, 'nested bullet with code');
  assert.equal(rendered.table, 2, 'table');
  assert.equal(rendered.injected, 0, 'raw <img> in the brief is shown as text');
  assert.equal(rendered.pwned, false);
  assert.equal(rendered.windowTitle, 'Tasklist - ES-1 - Save button', 'window name: ticket id once');
  assert.equal(rendered.heading, 'Save button', 'the heading drops the duplicated ticket id');
  assert.equal(rendered.chip, 'ES-1');
  viewer.close();

  step('picking: synthetic click annotates the item');
  await api('POST', `/api/reviews/${id}/pick`, { itemId: itemA.id });
  assert.ok((await api('GET', `/api/reviews/${id}`)).runtime.picking, 'should be picking');
  await api('POST', `/api/reviews/${id}/pick`, { itemId: itemA.id }).then(
    () => assert.fail('second pick should be refused'),
    () => {},
  );
  // Click the middle of the button using a second CDP connection to the same tab.
  const clicker = new WebSocket(appTarget.webSocketDebuggerUrl);
  await new Promise((r) => clicker.addEventListener('open', r, { once: true }));
  let nextId = 1;
  const pending = new Map();
  clicker.addEventListener('message', (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); });
  const call = (method, params) => new Promise((resolve) => { const i = nextId++; pending.set(i, resolve); clicker.send(JSON.stringify({ id: i, method, params })); });
  // The tab may still be loading (slow CI runners): wait for the button to exist.
  const rect = await until('fixture button rendered', async () => {
    const evaluated = await call('Runtime.evaluate', {
      expression: 'document.getElementById("save") ? JSON.stringify(document.getElementById("save").getBoundingClientRect()) : null',
      returnByValue: true,
    });
    const value = evaluated.result?.result?.value;
    return value ? JSON.parse(value) : null;
  });
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  clicker.close();

  const picked = await until('annotation created', async () => {
    const r = await api('GET', `/api/reviews/${id}`);
    return r.annotations.length && r;
  });
  const ann = picked.annotations[0];
  assert.equal(ann.kind, 'element');
  assert.equal(ann.itemId, itemA.id);
  assert.equal(ann.selector, '#save');
  assert.equal(ann.tag, 'button');
  assert.match(ann.text, /Save changes/);
  assert.ok(fs.statSync(ann.screenshot).size > 500, 'element screenshot should be a real PNG');
  assert.equal((await fetch(`${hub}/files/${id}/${ann.id}.png`)).headers.get('content-type'), 'image/png');
  assert.equal(picked.runtime.picking, null, 'picking mode should end after the click');

  step('console errors and failed requests were captured');
  await until('console entries', async () => (await api('GET', `/api/reviews/${id}`)).console.length >= 2);
  const { console: logs } = await api('GET', `/api/reviews/${id}`);
  assert.ok(logs.some((l) => l.text.includes('boom from fixture')));
  assert.ok(logs.some((l) => l.text.includes('404') || (l.url ?? '').includes('missing.json')));

  step('full-tab screenshot');
  const shot = await api('POST', `/api/reviews/${id}/screenshot`, { itemId: null });
  assert.equal(shot.kind, 'screenshot');
  assert.ok(fs.statSync(shot.screenshot).size > 500);

  step('cancelling a pick leaves no annotation');
  const before = (await api('GET', `/api/reviews/${id}`)).annotations.length;
  await api('POST', `/api/reviews/${id}/pick`, {});
  await api('POST', `/api/reviews/${id}/pick/cancel`, {});
  await until('picking ended', async () => !(await api('GET', `/api/reviews/${id}`)).runtime.picking);
  assert.equal((await api('GET', `/api/reviews/${id}`)).annotations.length, before);

  step('autosave + long-poll result resolves on verdict');
  await api('PATCH', `/api/reviews/${id}`, { notes: 'Looks off on hover', items: [{ id: itemA.id, checked: true, note: 'tiny' }] });
  const waiting = api('GET', `/api/reviews/${id}/result?wait=20`);
  await sleep(300);
  assert.equal((await api('GET', `/api/reviews/${id}/result`)).done, false);
  await api('POST', `/api/reviews/${id}/verdict`, { status: 'changes_requested' });
  const result = await waiting;
  assert.equal(result.status, 'changes_requested');
  assert.equal(result.done, true);
  assert.equal(result.notes, 'Looks off on hover');
  assert.equal(result.items[0].checked, true);
  assert.equal(result.items[0].annotations[0].selector, '#save');
  assert.match(result.summary, /Changes requested/);

  step('after a verdict nothing can be changed, in the window or through the API, until it is reopened');
  const locked = await openPage(targets.find((t) => t.url === `${hub}/review/${id}`));
  const stillEditable = await until('window locked', async () => {
    const left = await locked.evaluate(`JSON.stringify({
      editable: [...document.querySelectorAll('#main input:not(:disabled), #main button:not(:disabled), #main textarea:not([readonly])')].map((e) => e.id || e.dataset.pick || e.dataset.shot || e.dataset.note || e.className || e.tagName),
      buttons: ['ok', 'changes', 'pickGeneral', 'shotGeneral'].filter((b) => !document.getElementById(b).disabled),
      banner: document.getElementById('banner').textContent,
    })`);
    const state = JSON.parse(left);
    return state.banner.includes('Waiting for the next round') && state;
  });
  assert.deepEqual(stillEditable.editable, [], 'every control in the page is disabled or read-only');
  assert.deepEqual(stillEditable.buttons, []);
  locked.close();
  assert.equal(await statusOf('PATCH', `/api/reviews/${id}`, { notes: 'sneaky edit' }), 409);
  assert.equal(await statusOf('POST', `/api/reviews/${id}/pick`, {}), 409);
  assert.equal(await statusOf('POST', `/api/reviews/${id}/screenshot`, {}), 409);
  const annotationId = (await api('GET', `/api/reviews/${id}`)).annotations[0].id;
  assert.equal(await statusOf('DELETE', `/api/reviews/${id}/annotations/${annotationId}`), 409);
  assert.equal((await api('GET', `/api/reviews/${id}/result`)).notes, 'Looks off on hover', 'what the agent reads did not change');
  await api('POST', `/api/reviews/${id}/reopen`, {});
  assert.equal(await statusOf('PATCH', `/api/reviews/${id}`, { notes: 'Looks off on hover' }), 200, 'editable again after Reopen');
  await api('POST', `/api/reviews/${id}/verdict`, { status: 'changes_requested' });

  step('round 2 with the same label reuses the window and the app tab');
  const listTargets = async () => (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).filter((t) => t.type === 'page');
  const round2 = await api('POST', '/api/reviews', {
    title: 'ES-1 Save button (fixes)',
    label: 'ES-1',
    app_url: `http://127.0.0.1:${APP_PORT}/`,
    checklist: ['Button saves'],
  });
  assert.equal(round2.round, 2);
  assert.equal((await api('GET', `/api/reviews/${id}`)).successorId, round2.id, 'round 1 knows its successor');
  // The open window follows the thread by itself (its page navigates to the new round).
  await until('window moved to round 2', async () => (await listTargets()).some((t) => t.url === `${hub}/review/${round2.id}`));
  const afterRound2 = await listTargets();
  assert.equal(afterRound2.filter((t) => t.url.startsWith(`${hub}/review/`)).length, 1, 'still exactly one review window');
  assert.equal(afterRound2.filter((t) => t.url.startsWith(`http://127.0.0.1:${APP_PORT}`)).length, 1, 'the app tab is reused');
  const r2 = await api('GET', `/api/reviews/${round2.id}`);
  assert.equal(r2.history.length, 1);
  assert.equal(r2.history[0].status, 'changes_requested');
  assert.equal(r2.history[0].notes, 'Looks off on hover');

  step('a new round replaces an unanswered one');
  const round3 = await api('POST', '/api/reviews', { title: 'ES-1 again', label: 'ES-1', app_url: `http://127.0.0.1:${APP_PORT}/`, checklist: ['x'] });
  assert.equal(round3.round, 3);
  const superseded = await api('GET', `/api/reviews/${round2.id}/result`);
  assert.equal(superseded.status, 'superseded');
  assert.equal(superseded.done, true, 'an agent waiting on round 2 is released');
  assert.equal((await api('GET', `/api/reviews/${round3.id}`)).history.length, 2);
  assert.equal((await api('POST', '/api/reviews', { title: 'Other work', checklist: ['y'], open: false })).round, 1, 'no label: its own thread');
  assert.equal((await api('POST', '/api/reviews', { title: 'ES-1 - no label given', checklist: ['z'], open: false })).round, 4, 'the ticket id a title starts with joins the thread');
  assert.equal((await api('POST', '/api/reviews', { title: 'Something else', label: 'es-1', checklist: ['z'], open: false })).round, 5, 'labels match ignoring case');

  step('show app: each review keeps its own tab, and a closed one is reopened');
  const appTabs = async () => (await listTargets()).filter((t) => t.url.startsWith(`http://127.0.0.1:${APP_PORT}`)).map((t) => t.id);
  const first = await api('POST', '/api/reviews', { title: 'ES-3 first issue', app_url: `http://127.0.0.1:${APP_PORT}/`, checklist: ['x'] });
  await until('first linked', async () => (await api('GET', `/api/reviews/${first.id}`)).runtime.attached);
  const [firstTab] = await appTabs();
  const other = await api('POST', '/api/reviews', { title: 'ES-2 second issue', app_url: `http://127.0.0.1:${APP_PORT}/`, checklist: ['x'] });
  const otherTab = await until('second tab', async () => (await appTabs()).find((t) => t !== firstTab));
  await api('POST', `/api/reviews/${first.id}/app`, {});
  await api('POST', `/api/reviews/${other.id}/app`, {});
  assert.equal((await appTabs()).length, 2, 'showing a linked app opens nothing');
  await fetch(`http://127.0.0.1:${CDP_PORT}/json/close/${otherTab}`);
  await until('tab closed', async () => !(await appTabs()).includes(otherTab));
  await api('POST', `/api/reviews/${other.id}/app`, {});
  const reopened = await appTabs();
  assert.equal(reopened.length, 2, 'the closed app is reopened');
  assert.ok(reopened.includes(firstTab), 'the other review keeps its tab');

  step('Shift+Enter in a note sends "reviewed"');
  // Headless Edge does not open a second app window from a new launch, so open the review page as a tab.
  const otherWindow = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${hub}/review/${other.id}`, { method: 'PUT' })).json();
  const keys = await openPage(otherWindow);
  await until('window built', () => keys.evaluate(`document.querySelectorAll('.item').length === 1`));
  await keys.evaluate(`document.querySelector('.item input').click(); document.getElementById('notes').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }))`);
  await until('verdict sent', async () => (await api('GET', `/api/reviews/${other.id}/result`)).status === 'reviewed');
  keys.close();

  step('reviews survive a daemon restart');
  daemon.kill();
  await sleep(300);
  const daemon2 = launch('daemon', { env, stdio: 'ignore' });
  await until('daemon 2 up', async () => fetch(`${hub}/api/health`).then((r) => r.ok, () => false));
  assert.equal((await api('GET', `/api/reviews/${id}/result`)).status, 'changes_requested');
  daemon2.kill();

  step('MCP server lists tools and answers a call');
  const mcp = launch('mcp', { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const daemon3 = launch('daemon', { env, stdio: 'ignore' });
  await until('daemon 3 up', async () => fetch(`${hub}/api/health`).then((r) => r.ok, () => false));
  const replies = [];
  let buffer = '';
  mcp.stdout.on('data', (d) => {
    buffer += d;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    lines.filter(Boolean).forEach((l) => replies.push(JSON.parse(l)));
  });
  const rpc = async (rid, method, params) => {
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: rid, method, params })}\n`);
    return until(`mcp reply ${rid}`, () => replies.find((r) => r.id === rid));
  };
  assert.equal((await rpc(1, 'initialize', { protocolVersion: '2025-03-26' })).result.serverInfo.name, 'review-hub');
  const names = (await rpc(2, 'tools/list')).result.tools.map((t) => t.name);
  assert.deepEqual(names, ['request_review', 'wait_for_review', 'get_review', 'list_reviews']);
  const got = await rpc(3, 'tools/call', { name: 'get_review', arguments: { id } });
  assert.match(got.result.content[0].text, /Changes requested/);
  assert.ok(got.result.content.some((c) => c.type === 'image'), 'screenshots should come back as image content');
  mcp.kill();
  daemon3.kill();
  console.log('\nAll e2e checks passed');
} catch (err) {
  failed = true;
  console.error('\nFAILED:', err.message);
  console.error(err.stack);
} finally {
  // Close the Edge instance we started (it is detached from the daemon) via the browser endpoint.
  try {
    const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await sleep(500);
  } catch {
    /* Edge never started */
  }
  daemon.kill();
  app.close();
  await sleep(500);
  // Edge may still hold profile files for a moment on Windows; leftovers in %TEMP% must not fail the run.
  try {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    /* ignore */
  }
  process.exit(failed ? 1 : 0);
}
