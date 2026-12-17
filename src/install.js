// `review-hub.exe install`: put the exe in a stable per-user folder and register it as a Claude Code MCP server.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config, packaged } from './config.js';

export function install({ dir = config.installDir, register = true } = {}) {
  if (!packaged) throw new Error('install is for the packaged executable. From source, register it with: claude mcp add --scope user review-hub -- node <repo>/src/cli.js mcp');

  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'review-hub.exe');
  if (path.resolve(process.execPath).toLowerCase() !== path.resolve(target).toLowerCase()) {
    fs.copyFileSync(process.execPath, target);
    console.log(`Installed ${target}`);
  } else {
    console.log(`Already installed at ${target}`);
  }

  if (!register) return target;
  const run = (args) => spawnSync('claude', args, { encoding: 'utf8', shell: true });
  run(['mcp', 'remove', 'review-hub', '--scope', 'user']); // replace any earlier registration
  const added = run(['mcp', 'add', '--scope', 'user', 'review-hub', '--', `"${target}"`, 'mcp']);
  if (added.status === 0) {
    console.log('Registered the "review-hub" MCP server with Claude Code. Start a new Claude Code session to use it.');
  } else {
    console.log('Could not register with Claude Code automatically. Run this yourself:');
    console.log(`  claude mcp add --scope user review-hub -- "${target}" mcp`);
  }
  return target;
}
