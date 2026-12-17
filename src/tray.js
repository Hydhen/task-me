// The daemon's notification-area icon: starts the helper (see tray-script.js), keeps its menu in sync, relays clicks.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { config } from './config.js';
import { readWebFile } from './runtime.js';
import { TRAY_SCRIPT } from './tray-script.js';

export const trayEnabled = () => process.platform === 'win32' && process.env.REVIEW_TRAY !== '0';

const toAscii = (message) => JSON.stringify(message).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * Start the helper process. `REVIEW_TRAY_COMMAND` (tests) is a JSON array, [program, ...arguments], for a stand-in that
 * speaks the same protocol.
 * Returns { send(message), stop() }.
 */
export function launchHelper({ onMessage, onExit }) {
  let child;
  if (process.env.REVIEW_TRAY_COMMAND) {
    const [program, ...args] = JSON.parse(process.env.REVIEW_TRAY_COMMAND);
    child = spawn(program, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  } else {
    const dir = path.join(config.dataDir, 'tray');
    fs.mkdirSync(dir, { recursive: true });
    const script = path.join(dir, 'tray.ps1');
    const forDark = path.join(dir, 'tray-white.ico'); // the white mark, for a dark taskbar
    const forLight = path.join(dir, 'tray-black.ico');
    fs.writeFileSync(script, TRAY_SCRIPT);
    fs.writeFileSync(forDark, readWebFile('tray-white.ico'));
    fs.writeFileSync(forLight, readWebFile('tray-black.ico'));
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', script, '-IconForDark', forDark, '-IconForLight', forLight], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stderr.on('data', (d) => console.error(`Tray: ${String(d).trim()}`));
  }
  child.stdin.on('error', () => {}); // the helper may already be gone
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      onMessage(JSON.parse(line));
    } catch {
      // not ours (a PowerShell warning, say)
    }
  });
  child.on('error', (err) => console.error(`Tray: could not start (${err.message})`));
  child.on('exit', (code) => onExit?.(code));
  return {
    send: (message) => child.stdin.writable && child.stdin.write(`${toAscii(message)}\n`),
    stop: () => {
      child.stdin.end(); // the helper removes its icon when stdin closes
      setTimeout(() => child.kill(), 1500).unref();
    },
  };
}

/**
 * The icon for this daemon. `getState()` returns what the menu should show, `onClick(id)` receives
 * open | restart | check | quit. Does nothing when trays are off (not Windows, or REVIEW_TRAY=0).
 */
export function startTray({ getState, onClick }) {
  if (!trayEnabled()) return { running: () => false, refresh() {}, balloon() {}, stop() {} };

  let helper = null;
  let ready = false;
  let stopped = false;
  const crashes = [];
  let refreshTimer = null;

  const refresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => ready && helper?.send({ type: 'state', ...getState() }), 150);
  };

  const spawnHelper = () => {
    ready = false;
    helper = launchHelper({
      onMessage: (m) => {
        if (m.type === 'ready') {
          ready = true;
          helper.send({ type: 'state', ...getState() });
        } else if (m.type === 'click') {
          onClick(m.id);
        }
      },
      onExit: (code) => {
        ready = false;
        if (stopped) return;
        // Someone ended the helper (or it failed to start): try again a few times, then carry on without an icon.
        const now = Date.now();
        crashes.push(now);
        while (crashes[0] < now - 60_000) crashes.shift();
        if (crashes.length >= 3) return console.error(`Tray: helper keeps exiting (code ${code}); running without a tray icon`);
        setTimeout(() => !stopped && spawnHelper(), 2000);
      },
    });
  };
  spawnHelper();

  return {
    running: () => ready,
    refresh,
    balloon: (title, text) => ready && helper.send({ type: 'balloon', title, text }),
    stop: () => {
      stopped = true;
      clearTimeout(refreshTimer);
      helper?.stop();
    },
  };
}
