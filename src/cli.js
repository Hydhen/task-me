import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { api, ensureDaemon, pokeUpdateCheck, waitForVerdict } from './client.js';
import { config, packaged } from './config.js';
import { installApp, isRunningInstalled, uninstallApp } from './install.js';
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

Packaged exe (double-click it with no arguments to open the setup wizard, or the inbox once installed):
  setup                   Open the setup wizard.
  install [--no-register] [--no-shortcut]
                          Install without the wizard: copy to %LOCALAPPDATA%\\review-hub, register with Claude Code, add a shortcut.
  uninstall [--yes] [--purge]
                          Open the uninstall wizard; with --yes, uninstall right away. --purge also deletes all reviews and data.
  launch                  Open the inbox (or the setup wizard if not installed yet).`;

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
    case 'inbox':
      await openInbox();
      return;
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
    case undefined:
      // Double-clicked (or typed without arguments): run the GUI flow in a hidden copy so no console window lingers.
      if (!packaged) return console.log(USAGE);
      spawn(process.execPath, ['launch'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return;
    case 'launch': {
      if (!packaged) throw new Error('launch is for the packaged executable. From source: node src/cli.js inbox');
      if (!isRunningInstalled()) return (await import('./setup.js')).runSetup();
      await ensureDaemon();
      await pokeUpdateCheck(); // opening the app is a launch: look for an update
      await openInbox();
      return;
    }
    case 'setup':
      return (await import('./setup.js')).runSetup({ uninstall: args.includes('--uninstall') });
    case 'install':
      printSteps(await installApp({ register: !args.includes('--no-register'), shortcut: !args.includes('--no-shortcut') }));
      return;
    case 'uninstall':
      if (args.includes('--yes')) return printSteps(await uninstallApp({ purge: args.includes('--purge') }));
      spawn(process.execPath, ['setup', '--uninstall'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return;
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE);
      return;
    default:
      console.log(USAGE);
      process.exitCode = 1;
  }
}

function printSteps(steps) {
  for (const s of steps) console.log(`${s.ok ? 'ok  ' : 'FAIL'} ${s.label}${s.detail ? ` - ${s.detail}` : ''}`);
  if (steps.some((s) => !s.ok)) process.exitCode = 1;
}

/** Open the inbox window, or bring the one that is already open to the front. */
async function openInbox() {
  const { browser } = await import('./browser.js');
  await ensureDaemon();
  const open = (await browser.isUp()) && (await browser.targets()).find((t) => t.url === `${config.origin}/`);
  if (open) await browser.activate(open.id);
  else await browser.openAppWindow(`${config.origin}/`, { width: 520, height: 720, x: 40, y: 40 });
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
