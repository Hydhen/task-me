import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { browser } from './browser.js';
import { config } from './config.js';
import * as hub from './hub.js';
import { openInboxWindow } from './inbox.js';
import { readWebFile, selfCommand } from './runtime.js';
import * as store from './store.js';
import { splitTitle } from './titles.js';
import { startTray, trayEnabled } from './tray.js';
import * as updater from './updater.js';
import { version } from './version.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const routes = [];
const route = (method, pattern, handler) =>
  routes.push({ method, regex: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), handler });

const summary = (r) => ({
  id: r.id,
  title: r.title,
  label: r.label,
  ...splitTitle(r),
  round: r.round,
  status: r.status,
  appUrl: r.appUrl,
  checked: r.items.filter((i) => i.checked).length,
  total: r.items.length,
  annotations: r.annotations.length,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const withRuntime = (r) => ({
  ...r,
  ...splitTitle(r), // { ticket, summary } for display
  runtime: hub.runtime(r),
  // The window of an answered round follows the thread to its next round.
  successorId: store.successorOf(r)?.id ?? null,
  history: store.threadOf(r).filter((x) => x.round < r.round).map(({ round, status, notes, items, verdictAt }) => ({
    round,
    status,
    notes,
    verdictAt,
    items: items.filter((i) => i.note || !i.checked).map(({ text, checked, note }) => ({ text, checked, note })),
  })),
});

route('GET', '/api/health', async () => ({
  ok: true,
  version,
  cdp: await browser.isUp(),
  cdpPort: config.cdpPort,
  pid: process.pid,
  tray: tray.running(),
  update: updater.state,
}));

// Something launched (a Claude session, the app): look for an update now, unless one was checked recently.
route('POST', '/api/update/check', () => {
  updater.checkNow().catch(() => {}); // downloading can take a while: answer now, the inbox banner shows the result
  return { ok: true };
});

// Exits so the next CLI/MCP call starts a fresh daemon (used after an update). With { relaunch: true } the daemon
// starts its replacement itself (the tray, the Restart button). Reviews persist on disk.
route('POST', '/api/restart', ({ res, body }) => {
  res.on('finish', () => setTimeout(() => leave({ relaunch: body.relaunch === true }), 100));
  return { ok: true };
});
route('GET', '/api/reviews', () => store.list().map(summary));

route('POST', '/api/reviews', async ({ body }) => {
  const review = store.create({
    title: body.title,
    label: body.label,
    brief: body.brief,
    appUrl: body.appUrl ?? body.app_url,
    checklist: body.checklist,
    thread: body.thread,
  });
  // An unanswered earlier round of the same thread is replaced by this one
  for (const earlier of store.threadOf(review)) {
    if (earlier.id !== review.id && earlier.status === 'pending') {
      store.supersede(earlier);
      hub.release(earlier.id);
    }
  }
  if (body.open !== false) await hub.openReview(review);
  return { id: review.id, round: review.round, url: `${config.origin}/review/${review.id}` };
});

route('GET', '/api/reviews/:id', ({ params }) => withRuntime(store.get(params.id)));

route('PATCH', '/api/reviews/:id', ({ params, body }) => {
  const review = store.get(params.id);
  store.patch(review, body);
  return { ok: true };
});

route('DELETE', '/api/reviews/:id', ({ params }) => {
  hub.release(params.id);
  store.remove(params.id);
  return { ok: true };
});

route('POST', '/api/reviews/:id/open', async ({ params }) => {
  await hub.openReview(store.get(params.id));
  return { ok: true };
});

route('POST', '/api/reviews/:id/app', async ({ params }) => {
  await hub.showApp(store.get(params.id));
  return { ok: true };
});

route('POST', '/api/reviews/:id/verdict', ({ params, body }) => {
  const review = store.get(params.id);
  store.setVerdict(review, body.status, body.notes);
  hub.release(review.id);
  return store.toResult(review);
});

route('POST', '/api/reviews/:id/reopen', ({ params }) => {
  store.reopen(store.get(params.id));
  return { ok: true };
});

route('POST', '/api/reviews/:id/pick', async ({ params, body }) => {
  await hub.startPick(store.get(params.id), body.itemId);
  return { ok: true };
});

route('POST', '/api/reviews/:id/pick/cancel', ({ params }) => {
  hub.cancelPick(store.get(params.id));
  return { ok: true };
});

route('POST', '/api/reviews/:id/screenshot', async ({ params, body }) => {
  return hub.takeScreenshot(store.get(params.id), body.itemId);
});

route('DELETE', '/api/reviews/:id/annotations/:annotationId', ({ params }) => {
  store.removeAnnotation(store.get(params.id), params.annotationId);
  return { ok: true };
});

/** The agent-facing result; `?wait=SECONDS` long-polls until a verdict is given. */
route('GET', '/api/reviews/:id/result', async ({ params, query, res }) => {
  const review = store.get(params.id);
  const waitMs = Math.min(Number(query.get('wait')) || 0, 600) * 1000;
  if (review.status === 'pending' && waitMs > 0) {
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        store.events.off('change', onChange);
        resolve();
      };
      const onChange = (changed) => {
        if (changed.id === review.id && (changed.removed || changed.status !== 'pending')) done();
      };
      const timer = setTimeout(done, waitMs);
      store.events.on('change', onChange);
      res.on('close', done); // client went away
    });
  }
  return store.toResult(store.get(params.id));
});

function sendBytes(res, name, data) {
  res.writeHead(200, { 'content-type': MIME[path.extname(name)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(data);
}

function serveFile(res, file) {
  fs.readFile(file, (err, data) => (err ? send(res, 404, { error: 'Not found' }) : sendBytes(res, file, data)));
}

/** Web UI files: embedded in the executable, or read from web/ when running from source. */
function serveWeb(res, name) {
  try {
    sendBytes(res, name, readWebFile(name));
  } catch {
    send(res, 404, { error: 'Not found' });
  }
}

function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw new store.HttpError(413, 'Body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new store.HttpError(400, 'Invalid JSON body');
  }
}

/** Block DNS-rebinding (unexpected Host) and cross-site requests (foreign Origin). */
function isTrusted(req) {
  const allowedHosts = [`127.0.0.1:${config.port}`, `localhost:${config.port}`];
  if (!allowedHosts.includes(req.headers.host)) return false;
  const { origin } = req.headers;
  return !origin || allowedHosts.some((h) => origin === `http://${h}`);
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isTrusted(req)) return send(res, 403, { error: 'Forbidden' });
    const url = new URL(req.url, config.origin);
    const { pathname } = url;

    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      if (pathname === '/') return serveWeb(res, 'inbox.html');
      if (/^\/review\/[\w-]+$/.test(pathname)) return serveWeb(res, 'review.html');
      const shot = pathname.match(/^\/files\/([\w-]+)\/(a-[0-9a-f]+\.png)$/);
      if (shot) return serveFile(res, store.screenshotPath(shot[1], shot[2]));
      const asset = pathname.match(/^\/static\/([\w.-]+)$/);
      if (asset) return serveWeb(res, asset[1]);
      return send(res, 404, { error: 'Not found' });
    }

    for (const r of routes) {
      const match = r.method === req.method && pathname.match(r.regex);
      if (!match) continue;
      const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req);
      return send(res, 200, await r.handler({ params: match.groups ?? {}, body, query: url.searchParams, res }));
    }
    send(res, 404, { error: 'Not found' });
  } catch (err) {
    if (!(err instanceof store.HttpError)) console.error(err);
    send(res, err.status ?? 500, { error: err.message });
  }
});

/** Stop serving, then either quit or start a fresh copy of this program (which picks up an installed update). */
let leaving = false;
async function leave({ relaunch }) {
  if (leaving) return;
  leaving = true;
  tray.stop();
  server.closeAllConnections();
  await new Promise((resolve) => {
    server.close(resolve);
    setTimeout(resolve, 2000);
  });
  if (relaunch) {
    const { command, args } = selfCommand('daemon');
    spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }).unref();
  }
  process.exit(0);
}

/** What the tray menu shows right now. */
function trayState() {
  const pending = store.list().filter((r) => r.status === 'pending').length;
  const u = updater.state;
  let update = { updateLabel: 'Check for updates', updateId: 'check', updateEnabled: true };
  if (u.ready) update = { updateLabel: `Restart to update to v${u.ready}`, updateId: 'restart', updateEnabled: true };
  else if (u.checking) update = { updateLabel: 'Checking for updates...', updateId: 'check', updateEnabled: false };
  else if (!updater.available()) update = { updateLabel: 'Updates are off in this build', updateId: 'check', updateEnabled: false };
  else if (u.error) update = { updateLabel: 'Update check failed - try again', updateId: 'check', updateEnabled: true };
  return {
    pending,
    status: `Review hub v${version} - ${pending ? `${pending} waiting for you` : 'nothing waiting'}`,
    tooltip: pending ? `Review hub - ${pending} waiting for you` : 'Review hub',
    ...update,
  };
}

async function checkForUpdate() {
  const before = updater.state.ready;
  const state = await updater.checkNow({ force: true });
  if (state.ready && !before) tray.balloon('Update ready', `Review hub v${state.ready} is installed. Restart it from this menu to use it.`);
  else if (state.error) tray.balloon('Update check failed', state.error);
  else if (!state.ready) tray.balloon('Review hub is up to date', `You have v${version}, the latest release.`);
}

let lastOpen = 0;
function onTrayClick(id) {
  if (id === 'open') {
    if (Date.now() - lastOpen < 800) return; // a double click arrives as two clicks
    lastOpen = Date.now();
    openInboxWindow().catch((err) => console.error(`Tray: could not open the dashboard: ${err.message}`));
  } else if (id === 'restart') leave({ relaunch: true });
  else if (id === 'check') checkForUpdate().catch((err) => console.error(err));
  else if (id === 'quit') leave({ relaunch: false });
}

let tray = { running: () => false, refresh() {}, balloon() {}, stop() {} };

store.loadAll();
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${config.port} is already in use (is the daemon already running?)` : err);
  process.exit(1);
});
server.listen(config.port, '127.0.0.1', () => {
  console.log(`Review hub v${version} on ${config.origin}  (Edge debug port ${config.cdpPort}, data in ${config.dataDir})`);
  // The tray starts only once we own the port, so a second daemon that lost the race never shows an icon.
  tray = startTray({ getState: trayState, onClick: onTrayClick });
  store.events.on('change', () => tray.refresh());
  updater.events.on('change', () => tray.refresh());
  updater.startAutoUpdate({
    isIdle: () => store.list().every((r) => r.status !== 'pending'),
    // An installed update restarts the daemon (rather than quitting) so the icon is still there afterwards.
    onInstalled: () => leave({ relaunch: trayEnabled() }),
  });
});
