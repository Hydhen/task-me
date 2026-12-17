import fs from 'node:fs';
import { api, waitForVerdict } from './client.js';
import { config, packaged } from './config.js';
import { install } from './install.js';
import { checkForUpdate, installUpdate } from './updater.js';
import { version } from './version.js';

const USAGE = `review <command>

  open <spec.json|->      Create a review from a JSON spec (file or stdin) and open its window. Prints the id.
                          spec: { title, brief, checklist: [...], app_url?, label? }
  wait <id> [seconds]     Block until the human gives a verdict (default 300s). Prints the result as JSON.
  get <id> [--summary]    Print the current result (JSON, or the markdown summary).
  list                    List reviews.
  inbox                   Open the inbox window.
  daemon                  Run the daemon in the foreground.
  mcp                     Run the MCP server on stdio (this is what Claude Code launches).
  version                 Print the version.
  update                  Check for a newer release and install it.
  install [--no-register] Install the exe under %LOCALAPPDATA%\\review-hub and register it with Claude Code.`;

const [command, ...args] = process.argv.slice(2);

async function main() {
  switch (command) {
    case 'open': {
      const raw = args[0] === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(args[0], 'utf8');
      const spec = JSON.parse(raw);
      const { id, url } = await api('POST', '/api/reviews', spec);
      console.log(JSON.stringify({ id, url }));
      return;
    }
    case 'wait': {
      const result = await waitForVerdict(args[0], Number(args[1]) || 300);
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.done ? 0 : 2; // 2 = still pending, call again
      return;
    }
    case 'get': {
      const result = await api('GET', `/api/reviews/${args[0]}/result`);
      console.log(args.includes('--summary') ? result.summary : JSON.stringify(result, null, 2));
      return;
    }
    case 'list': {
      for (const r of await api('GET', '/api/reviews')) {
        console.log(`${r.id}  ${r.status.padEnd(17)} ${r.checked}/${r.total}  ${r.label ? `[${r.label}] ` : ''}${r.title}`);
      }
      return;
    }
    case 'inbox': {
      const { browser } = await import('./browser.js');
      await api('GET', '/api/health');
      await browser.openAppWindow(`${config.origin}/`, { width: 520, height: 720, x: 40, y: 40 });
      return;
    }
    case 'daemon':
      await import('./daemon.js');
      return;
    case 'mcp':
      await import('./mcp.js');
      return;
    case 'version':
      console.log(version);
      return;
    case 'update': {
      if (!packaged) throw new Error(`Running from source (v${version}). Update with git pull.`);
      const update = await checkForUpdate();
      if (!update) return console.log(`Up to date (v${version}).`);
      await installUpdate(update);
      console.log(`Updated v${version} -> v${update.version}.`);
      // A running daemon exits so the next call starts the new version; no daemon running is fine too.
      await fetch(`${config.origin}/api/restart`, { method: 'POST' }).catch(() => {});
      return;
    }
    case 'install':
      install({ register: !args.includes('--no-register') });
      return;
    default:
      console.log(USAGE);
      process.exitCode = command ? 1 : 0;
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
