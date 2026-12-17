import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

// scripts/build.mjs replaces these identifiers with literals when bundling the executable.
// From source they are undefined and the values come from package.json.
const pkg = () => JSON.parse(fs.readFileSync(path.join(config.root, 'package.json'), 'utf8'));

export const version = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : pkg().version;
export const updateRepo = typeof __UPDATE_REPO__ === 'string' ? __UPDATE_REPO__ : null; // "owner/name"
export const updatePublicKey = typeof __UPDATE_PUBLIC_KEY__ === 'string' ? __UPDATE_PUBLIC_KEY__ : null;

const parse = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);

/** Positive when a is newer than b. Pre-release suffixes are ignored. */
export function compareVersions(a, b) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}
