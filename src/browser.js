import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { config } from './config.js';

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\Application\\msedge.exe`,
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/microsoft-edge',
];

export function findEdge() {
  if (config.edgePath) return config.edgePath;
  const found = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Microsoft Edge not found. Set REVIEW_EDGE_PATH to msedge.exe.');
  return found;
}

const base = `http://127.0.0.1:${config.cdpPort}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Wraps a dedicated Edge profile that always runs with --remote-debugging-port.
 * Chromium refuses the flag on the default profile, so reviews live in their own profile
 * (sign in to your apps there once; it persists).
 */
export const browser = {
  cdpBase: base,

  async isUp() {
    try {
      const res = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(1000) });
      return res.ok;
    } catch {
      return false;
    }
  },

  /** Launch Edge with the review profile. If already running, Chromium hands off to the live instance. */
  async launch(extraArgs = []) {
    const args = [
      `--user-data-dir=${config.profileDir}`,
      `--remote-debugging-port=${config.cdpPort}`,
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      ...(config.headless ? ['--headless=new'] : []),
      ...extraArgs,
    ];
    const child = spawn(findEdge(), args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    for (let i = 0; i < 60; i++) {
      if (await this.isUp()) return;
      await sleep(250);
    }
    throw new Error(`Edge did not expose the debugging port ${config.cdpPort} in time`);
  },

  async openAppWindow(url, { width = 560, height = 920, x = 80, y = 60 } = {}) {
    await this.launch([`--app=${url}`, `--window-size=${width},${height}`, `--window-position=${x},${y}`]);
  },

  /** A plain app window in the user's own Edge profile (no debug port): used by the setup wizard. */
  openPlainAppWindow(url, { width = 560, height = 700 } = {}) {
    spawn(findEdge(), [`--app=${url}`, `--window-size=${width},${height}`], { detached: true, stdio: 'ignore' }).unref();
  },

  /** Close the review profile's Edge entirely (needed before its folder can be deleted). */
  async quit() {
    if (!(await this.isUp())) return;
    const version = await (await fetch(`${base}/json/version`)).json();
    const { CdpClient } = await import('./cdp.js');
    const cdp = await CdpClient.connect(version.webSocketDebuggerUrl);
    await cdp.send('Browser.close').catch(() => {});
    for (let i = 0; i < 20 && (await this.isUp()); i++) await sleep(250);
  },

  async targets() {
    const res = await fetch(`${base}/json/list`);
    const all = await res.json();
    return all.filter((t) => t.type === 'page');
  },

  async activate(targetId) {
    await fetch(`${base}/json/activate/${targetId}`).catch(() => {});
  },

  /** Bring a tab in front of the user, restoring its window first if it is minimized. */
  async show(targetId) {
    const version = await (await fetch(`${base}/json/version`)).json();
    const { CdpClient } = await import('./cdp.js');
    const cdp = await CdpClient.connect(version.webSocketDebuggerUrl);
    try {
      const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget', { targetId });
      if (bounds.windowState === 'minimized') await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    } finally {
      cdp.close();
    }
    await this.activate(targetId);
  },

  /** Open a URL as a new tab (or a new window if there is no normal browser window yet). */
  async openPage(url, { newWindow = false } = {}) {
    if (newWindow) {
      const version = await (await fetch(`${base}/json/version`)).json();
      const { CdpClient } = await import('./cdp.js');
      const cdp = await CdpClient.connect(version.webSocketDebuggerUrl);
      try {
        const { targetId } = await cdp.send('Target.createTarget', { url, newWindow: true });
        return targetId;
      } finally {
        cdp.close();
      }
    }
    const res = await fetch(`${base}/json/new?${encodeURI(url)}`, { method: 'PUT' });
    if (!res.ok) throw new Error(`Could not open tab: ${res.status}`);
    return (await res.json()).id;
  },

  async close(targetId) {
    await fetch(`${base}/json/close/${targetId}`).catch(() => {});
  },
};
