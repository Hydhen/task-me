// Where files come from and how the program re-launches itself, source vs packaged.
import fs from 'node:fs';
import path from 'node:path';
import { getAsset } from 'node:sea';
import { config, packaged } from './config.js';

/** Contents of web/<name>: embedded in the executable, or read from disk when running from source. */
export function readWebFile(name) {
  if (packaged) return Buffer.from(getAsset(`web/${name}`));
  return fs.readFileSync(path.join(config.root, 'web', name));
}

/** Command line that runs this program with the given subcommand (daemon, mcp, ...). */
export function selfCommand(subcommand) {
  return packaged
    ? { command: process.execPath, args: [subcommand] }
    : { command: process.execPath, args: [path.join(config.root, 'src', 'cli.js'), subcommand] };
}
