// Open the inbox window, or bring the one that is already open to the front. Used by the CLI and the tray.
import { browser } from './browser.js';
import { config } from './config.js';

export async function openInboxWindow() {
  const open = (await browser.isUp()) && (await browser.targets()).find((t) => t.url === `${config.origin}/`);
  if (open) await browser.activate(open.id);
  else await browser.openAppWindow(`${config.origin}/`, { width: 520, height: 720, x: 40, y: 40 });
}
