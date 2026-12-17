// The double-click wizard: a short-lived local server + an Edge app window showing web/setup.html.
// It runs inside the exe that was double-clicked (typically from Downloads), which is why it is not part of the daemon.
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { browser } from './browser.js';
import { config } from './config.js';
import { claudeAvailable, installApp, installedExe, installedVersion, uninstallApp } from './install.js';
import { readWebFile } from './runtime.js';
import { version } from './version.js';

const STATIC_TYPES = { '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const STATIC_FILES = /^\/static\/(setup\.css|setup-favicon\.svg|geist-variable\.woff2|geist-mono-variable\.woff2)$/;
const IDLE_EXIT_MS = 45_000; // the page pings every 3s; when it stops (window closed) we are done
const MAX_LIFETIME_MS = 20 * 60_000;

export async function runSetup({ uninstall = false } = {}) {
  const token = randomUUID();
  const startedAt = Date.now();
  let lastPing = 0;
  const claude = claudeAvailable(); // slow: resolved while the page loads
  let host;

  const send = (res, status, payload, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(typeof payload === 'string' || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload));
  };
  const readJson = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  };

  const server = http.createServer(async (req, res) => {
    try {
      // Same guards as the daemon: only our own origin, and the secret from the URL for anything that acts.
      const origin = req.headers.origin;
      if (req.headers.host !== host || (origin && origin !== `http://${host}`)) return send(res, 403, { error: 'Forbidden' });
      const { pathname } = new URL(req.url, `http://${host}`);

      if (req.method === 'GET' && pathname === '/') return send(res, 200, readWebFile('setup.html'), 'text/html; charset=utf-8');
      const asset = req.method === 'GET' && pathname.match(STATIC_FILES);
      if (asset) return send(res, 200, readWebFile(asset[1]), STATIC_TYPES[path.extname(asset[1])]);

      if (!pathname.startsWith('/api/') || req.headers['x-setup-token'] !== token) return send(res, 403, { error: 'Forbidden' });

      if (pathname === '/api/ping') {
        lastPing = Date.now();
        return send(res, 200, { ok: true });
      }
      if (pathname === '/api/state') {
        return send(res, 200, {
          mode: uninstall ? 'uninstall' : 'install',
          version,
          installDir: config.installDir,
          localAppData: process.env.LOCALAPPDATA ?? null,
          dataDir: config.dataDir,
          installedVersion: await installedVersion(),
          claude: await claude,
        });
      }
      if (pathname === '/api/run' && req.method === 'POST') {
        const options = await readJson(req);
        const steps = uninstall ? await uninstallApp({ purge: Boolean(options.purge) }) : await installApp({ register: options.register !== false, shortcut: options.shortcut !== false });
        return send(res, 200, { steps, ok: steps.every((s) => s.ok) });
      }
      if (pathname === '/api/finish' && req.method === 'POST') {
        const { open } = await readJson(req);
        res.on('finish', () => {
          // Open the installed copy (not this one: it may live in Downloads) and leave.
          if (open && !uninstall) spawn(installedExe(), ['launch'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
          setTimeout(() => process.exit(0), 200);
        });
        return send(res, 200, { ok: true });
      }
      send(res, 404, { error: 'Not found' });
    } catch (err) {
      send(res, 500, { error: err.message });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  host = `127.0.0.1:${server.address().port}`;
  const url = `http://${host}/?t=${token}`;

  setInterval(() => {
    const abandoned = lastPing && Date.now() - lastPing > IDLE_EXIT_MS;
    if (abandoned || Date.now() - startedAt > MAX_LIFETIME_MS) process.exit(0);
  }, 5000).unref();

  if (process.env.REVIEW_SETUP_NO_WINDOW === '1') {
    console.log(`Setup: ${url}`); // tests drive the page's API directly
  } else {
    try {
      browser.openPlainAppWindow(url, { width: 576, height: 759 }); // outer size: the page area is 560 x 720
    } catch {
      spawn('cmd.exe', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
  }
  return new Promise(() => {}); // lives until finish, an abandoned window, or the lifetime cap
}

