// Shared by the CLI and the MCP server: talk to the daemon, starting it if needed.
import { spawn } from 'node:child_process';
import { config } from './config.js';
import { selfCommand } from './runtime.js';
import { compareVersions, version } from './version.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function health() {
  try {
    const res = await fetch(`${config.origin}/api/health`, { signal: AbortSignal.timeout(1000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Make sure a daemon at least as new as this program is running, replacing an older one (after an update). */
export async function ensureDaemon() {
  const running = await health();
  if (running && compareVersions(version, running.version ?? '0.0.0') <= 0) return;
  if (running) {
    await fetch(`${config.origin}/api/restart`, { method: 'POST' }).catch(() => {});
    for (let i = 0; i < 40 && (await health()); i++) await sleep(100);
  }
  const { command, args } = selfCommand('daemon');
  spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }).unref();
  for (let i = 0; i < 40; i++) {
    if (await health()) return;
    await sleep(150);
  }
  throw new Error(`Could not start the review daemon on port ${config.port}`);
}

/** Ask a daemon that is already running to look for an update (a launch is a good moment). Never starts one. */
export function pokeUpdateCheck() {
  return fetch(`${config.origin}/api/update/check`, { method: 'POST', signal: AbortSignal.timeout(2000) }).catch(() => {});
}

export async function api(method, route, body) {
  await ensureDaemon();
  const res = await fetch(`${config.origin}${route}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error ?? `HTTP ${res.status}`);
  return payload;
}

/** Wait for a verdict, re-polling in short slices so a hung connection never outlives the deadline. */
export async function waitForVerdict(id, timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const remaining = Math.ceil((deadline - Date.now()) / 1000);
    const result = await api('GET', `/api/reviews/${id}/result?wait=${Math.max(1, Math.min(remaining, 25))}`);
    if (result.done || remaining <= 25) return result;
  }
}
