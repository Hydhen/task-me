import os from 'node:os';
import path from 'node:path';
import { isSea } from 'node:sea';
import { fileURLToPath } from 'node:url';

/** True when running as the packaged single-file executable rather than `node src/...`. */
export const packaged = isSea();

// Packaged: user data lives in %LOCALAPPDATA%\review-hub so updating or moving the exe never touches it.
const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const root = packaged ? path.dirname(process.execPath) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultDataDir = packaged ? path.join(localAppData, 'review-hub', 'data') : path.join(root, 'data');

export const config = {
  root,
  port: Number(process.env.REVIEW_PORT) || 4780,
  cdpPort: Number(process.env.REVIEW_CDP_PORT) || 9223,
  dataDir: path.resolve(process.env.REVIEW_DATA_DIR || defaultDataDir),
  edgePath: process.env.REVIEW_EDGE_PATH || null,
  headless: process.env.REVIEW_HEADLESS === '1',
  installDir: path.join(localAppData, 'review-hub'),
};

config.origin = `http://127.0.0.1:${config.port}`;
config.profileDir = path.join(config.dataDir, 'edge-profile');
config.reviewsDir = path.join(config.dataDir, 'reviews');
