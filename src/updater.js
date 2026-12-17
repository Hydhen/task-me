// Self-update from GitHub releases, modelled on Tracket's signed updater:
// the release carries the exe plus a detached Ed25519 signature, and the public key is baked into the build,
// so an installed hub only accepts what this project's release pipeline produced.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { packaged } from './config.js';
import { compareVersions, updatePublicKey, updateRepo, version } from './version.js';

export const ASSET_NAME = 'review-hub-win-x64.exe';
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MIN_LAUNCH_INTERVAL_MS = 30 * 60 * 1000;

const api = () => process.env.REVIEW_UPDATE_API || 'https://api.github.com';
const token = () => process.env.REVIEW_UPDATE_TOKEN || process.env.GITHUB_TOKEN || null;

/** What the UI and `review-hub version` can show. `ready` is set once an update is installed but not yet running. */
export const state = { ready: null, checkedAt: null, error: null, checking: false };
/** Emits 'change' whenever `state` does (the tray menu follows it). */
export const events = new EventEmitter();
/** False for builds that cannot update (running from source) or when REVIEW_AUTO_UPDATE=0. */
export const available = () => packaged && process.env.REVIEW_AUTO_UPDATE !== '0';

const headers = (accept) => ({
  accept,
  'user-agent': `review-hub/${version}`,
  ...(token() ? { authorization: `Bearer ${token()}` } : {}),
});

async function download(asset) {
  // Private repositories only serve assets through the API URL, with a token.
  const url = token() ? asset.url : asset.browser_download_url;
  const res = await fetch(url, { headers: headers('application/octet-stream'), signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Download of ${asset.name} failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The newest release if it is newer than the running version, else null. Throws on network problems. */
export async function checkForUpdate() {
  if (!updateRepo) throw new Error('This build has no update repository configured');
  const res = await fetch(`${api()}/repos/${updateRepo}/releases/latest`, {
    headers: headers('application/vnd.github+json'),
    signal: AbortSignal.timeout(15_000),
  });
  state.checkedAt = new Date().toISOString();
  if (res.status === 404) return null; // no release published yet
  if (!res.ok) throw new Error(`Update check failed: HTTP ${res.status}`);
  const release = await res.json();
  const latest = String(release.tag_name).replace(/^v/, '');
  if (compareVersions(latest, version) <= 0) return null;
  const exe = release.assets?.find((a) => a.name === ASSET_NAME);
  const sig = release.assets?.find((a) => a.name === `${ASSET_NAME}.sig`);
  if (!exe || !sig) throw new Error(`Release v${latest} has no ${ASSET_NAME} and signature`);
  return { version: latest, exe, sig };
}

function verifySignature(bytes, signatureBase64) {
  if (!updatePublicKey) throw new Error('This build has no update public key');
  const ok = crypto.verify(null, bytes, crypto.createPublicKey(updatePublicKey), Buffer.from(signatureBase64.trim(), 'base64'));
  if (!ok) throw new Error('Signature check failed: refusing to install this update');
}

/** Download, verify, smoke-test and swap in the new exe. Takes effect the next time the program starts. */
export async function installUpdate(update) {
  if (!packaged) throw new Error('Only the packaged executable updates itself (running from source: git pull)');
  const current = process.execPath;
  const { dir, name, ext } = path.parse(current);
  const next = path.join(dir, `${name}.new${ext}`);
  const old = path.join(dir, `${name}.old${ext}`);

  const [bytes, sig] = await Promise.all([download(update.exe), download(update.sig)]);
  verifySignature(bytes, sig.toString('utf8'));

  fs.writeFileSync(next, bytes);
  try {
    // A signed but broken build must not replace a working one.
    const probe = spawnSync(next, ['version'], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
    if (probe.stdout?.trim() !== update.version) {
      throw new Error(`The downloaded build reports "${probe.stdout?.trim() || probe.stderr?.trim() || 'nothing'}" instead of ${update.version}`);
    }
    // A running exe can be renamed but not overwritten, so move it aside first.
    fs.rmSync(old, { force: true });
    fs.renameSync(current, old);
    try {
      fs.renameSync(next, current);
    } catch (err) {
      fs.renameSync(old, current);
      throw err;
    }
  } catch (err) {
    fs.rmSync(next, { force: true });
    throw err;
  }
  state.ready = update.version;
  return update.version;
}

/** Remove what a previous update left behind (the old exe is locked until its processes exit). */
export function cleanupLeftovers() {
  if (!packaged) return;
  const { dir, name, ext } = path.parse(process.execPath);
  for (const leftover of [`${name}.old${ext}`, `${name}.new${ext}`]) {
    try {
      fs.rmSync(path.join(dir, leftover), { force: true });
    } catch {
      /* still in use by another running process; next start will retry */
    }
  }
}

let isIdle = () => false;
let afterInstall = () => process.exit(0); // what to do once an update is installed and nobody is busy

/**
 * Check for a newer release and install it. Called by the background loop (force + exit when idle) and whenever
 * something launches (a Claude session starts, the app is opened): those are throttled and never stop the daemon,
 * since a human may be looking at it; the inbox shows a restart banner instead.
 */
export async function checkNow({ force = false, exitWhenIdle = false } = {}) {
  if (!available() || state.ready || state.checking) return state;
  const recent = state.checkedAt && Date.now() - Date.parse(state.checkedAt) < MIN_LAUNCH_INTERVAL_MS;
  if (recent && !force) return state;
  state.checking = true;
  events.emit('change');
  try {
    const update = await checkForUpdate();
    if (update) {
      await installUpdate(update);
      console.log(`Updated to v${state.ready}`);
      if (exitWhenIdle && isIdle()) setTimeout(() => afterInstall(), 500);
    }
    state.error = null;
  } catch (err) {
    state.error = err.message;
    console.error(`Update: ${err.message}`);
  } finally {
    state.checking = false;
    events.emit('change');
  }
  return state;
}

/** Background loop for the daemon: check shortly after start and every 6 hours; exit once idle after installing. */
export function startAutoUpdate({ isIdle: idle, onInstalled }) {
  if (!available()) return;
  isIdle = idle;
  if (onInstalled) afterInstall = onInstalled;
  cleanupLeftovers();
  const cycle = () => checkNow({ force: true, exitWhenIdle: true });
  setTimeout(cycle, Number(process.env.REVIEW_UPDATE_DELAY_MS) || 15_000).unref();
  setInterval(cycle, CHECK_INTERVAL_MS).unref();
}
