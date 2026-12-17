// Install / uninstall the packaged exe for the current user: no admin rights, nothing outside the user profile.
//   - the exe, copied to %LOCALAPPDATA%\review-hub
//   - the Claude Code MCP registration (user scope)
//   - a Start Menu shortcut
//   - an "Apps & features" entry, so Windows can uninstall it
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { browser } from './browser.js';
import { config, packaged } from './config.js';
import { version } from './version.js';

const APP_NAME = 'Review hub';
const CLAUDE = process.env.REVIEW_CLAUDE_COMMAND || 'claude';
const REGISTRY_KEY = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${process.env.REVIEW_UNINSTALL_KEY || 'ReviewHub'}`;

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export const installedExe = () => path.join(config.installDir, 'review-hub.exe');
const shortcutPath = () =>
  path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${APP_NAME}.lnk`);

/**
 * Delete things once this process (maybe the exe being deleted) has exited: a hidden batch file retries until the files
 * are free, then removes itself. It uses cmd built-ins only (del, rmdir, if, goto), never ping, timeout or PowerShell:
 * a console program started from a hidden cmd opens a visible window, and that popped up on every uninstall.
 * The batch only names things relative to `cwd` (cmd reads the file in the OEM code page, so a user name like "Loïc"
 * would break absolute paths); `probe` is a name that no longer exists once the commands have worked.
 */
function deleteAfterExit({ cwd, lines, probe }) {
  const file = path.join(os.tmpdir(), `review-hub-cleanup-${process.pid}.cmd`);
  const script = ['@echo off', 'set tries=0', ':retry', ...lines, `if not exist "${probe}" goto done`, 'set /a tries+=1', 'if %tries% lss 1000000 goto retry', ':done', '(goto) 2>nul & del /f /q "%~f0"', ''];
  fs.writeFileSync(file, script.join('\r\n'));
  spawn('cmd.exe', ['/d', '/s', '/c', `""${file}""`], { cwd, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
}

export const isRunningInstalled = () => packaged && samePath(process.execPath, installedExe());

/** Run a command without blocking the event loop (the setup page keeps pinging while we work). */
function run(command, args, { shell = false, timeout = 60_000 } = {}) {
  return new Promise((resolve) => {
    // With a shell, hand over one command line (the callers quote what needs it) instead of an args array.
    const child = shell ? spawn([command, ...args].join(' '), { shell: true, windowsHide: true }) : spawn(command, args, { windowsHide: true });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const timer = setTimeout(() => child.kill(), timeout);
    child.on('error', (err) => resolve({ status: -1, output: err.message }));
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, output: output.trim() });
    });
  });
}

export async function claudeAvailable() {
  return (await run(CLAUDE, ['--version'], { shell: true, timeout: 20_000 })).status === 0;
}

export async function installedVersion() {
  if (!fs.existsSync(installedExe())) return null;
  const probe = await run(installedExe(), ['version'], { timeout: 15_000 });
  return probe.status === 0 ? probe.output : null;
}

/** Each step reports instead of throwing, so the wizard can show what worked and what did not. */
async function step(id, label, action) {
  try {
    return { id, label, ok: true, detail: (await action()) ?? '' };
  } catch (err) {
    return { id, label, ok: false, detail: err.message };
  }
}

const psQuote = (s) => `'${s.replaceAll("'", "''")}'`;

async function copySelf() {
  const target = installedExe();
  if (isRunningInstalled()) return 'Already running from the install folder';
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) {
    // The installed exe may be running (the daemon): it can be renamed, not overwritten.
    const aside = path.join(path.dirname(target), `review-hub.old-${Date.now()}.exe`);
    fs.renameSync(target, aside);
  }
  fs.copyFileSync(process.execPath, target);
  return target;
}

export async function installApp({ register = true, shortcut = true } = {}) {
  if (!packaged) throw new Error('Setup is for the packaged executable. From source: claude mcp add --scope user review-hub -- node <repo>/src/cli.js mcp');
  const target = installedExe();
  const steps = [await step('copy', 'Copy to the install folder', copySelf)];
  if (!steps[0].ok) return steps;

  if (register) {
    steps.push(
      await step('mcp', 'Register with Claude Code', async () => {
        await run(CLAUDE, ['mcp', 'remove', 'review-hub', '--scope', 'user'], { shell: true }); // replace an earlier registration
        const added = await run(CLAUDE, ['mcp', 'add', '--scope', 'user', 'review-hub', '--', `"${target}"`, 'mcp'], { shell: true });
        if (added.status !== 0) throw new Error(`claude mcp add failed. Run it yourself: claude mcp add --scope user review-hub -- "${target}" mcp`);
        return 'Start a new Claude Code session to use it';
      }),
    );
  }
  if (shortcut) {
    steps.push(
      await step('shortcut', 'Add a Start Menu shortcut', async () => {
        const lnk = shortcutPath();
        fs.mkdirSync(path.dirname(lnk), { recursive: true });
        const script = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(lnk)});$s.TargetPath=${psQuote(target)};$s.WorkingDirectory=${psQuote(path.dirname(target))};$s.Description='Review hub';$s.IconLocation=${psQuote(target + ',0')};$s.WindowStyle=7;$s.Save()`;
        const made = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]);
        if (made.status !== 0) throw new Error(made.output || 'PowerShell failed');
        return lnk;
      }),
    );
  }
  steps.push(
    await step('registry', 'Add to Apps & features', async () => {
      const values = [
        ['DisplayName', 'REG_SZ', APP_NAME],
        ['DisplayVersion', 'REG_SZ', version],
        ['Publisher', 'REG_SZ', 'Hydhen'],
        ['InstallLocation', 'REG_SZ', path.dirname(target)],
        ['DisplayIcon', 'REG_SZ', target],
        ['UninstallString', 'REG_SZ', `"${target}" uninstall`],
        ['NoModify', 'REG_DWORD', '1'],
        ['NoRepair', 'REG_DWORD', '1'],
      ];
      for (const [name, type, data] of values) {
        const added = await run('reg', ['add', REGISTRY_KEY, '/v', name, '/t', type, '/d', data, '/f']);
        if (added.status !== 0) throw new Error(added.output);
      }
    }),
  );
  return steps;
}

/** Remove everything installApp added. `purge` also deletes reviews, screenshots and the review browser profile. */
export async function uninstallApp({ purge = false } = {}) {
  const target = installedExe();
  const steps = [];
  steps.push(await step('stop', 'Stop the hub', async () => {
    await fetch(`${config.origin}/api/restart`, { method: 'POST', signal: AbortSignal.timeout(2000) }).catch(() => {});
    if (purge) await browser.quit(); // the review profile must be closed before it can be deleted
  }));
  steps.push(await step('mcp', 'Remove from Claude Code', async () => {
    const removed = await run(CLAUDE, ['mcp', 'remove', 'review-hub', '--scope', 'user'], { shell: true });
    return removed.status === 0 ? '' : 'Not registered (or Claude Code is not installed)';
  }));
  steps.push(await step('shortcut', 'Remove the Start Menu shortcut', async () => fs.rmSync(shortcutPath(), { force: true })));
  steps.push(await step('registry', 'Remove from Apps & features', async () => {
    await run('reg', ['delete', REGISTRY_KEY, '/f']);
  }));
  steps.push(await step('files', purge ? 'Delete the program and all review data' : 'Delete the program (reviews are kept)', async () => {
    // This process may be the very exe being deleted, and Windows won't delete a running exe.
    const dir = path.dirname(target);
    const inside = (p) => path.resolve(p).toLowerCase().startsWith(path.resolve(dir).toLowerCase() + path.sep);
    if (purge) {
      const elsewhere = inside(config.dataDir) ? [] : [`rmdir /s /q "${config.dataDir}" 2>nul`];
      deleteAfterExit({ cwd: path.dirname(dir), lines: [`rmdir /s /q "${path.basename(dir)}" 2>nul`, ...elsewhere], probe: path.basename(dir) });
    } else {
      const exe = path.basename(target);
      deleteAfterExit({ cwd: dir, lines: [`del /f /q "${exe}" 2>nul`, 'del /f /q "review-hub.old*.exe" "review-hub.new.exe" 2>nul'], probe: exe });
    }
    return purge ? '' : `Your reviews stay in ${config.dataDir}`;
  }));
  return steps;
}
