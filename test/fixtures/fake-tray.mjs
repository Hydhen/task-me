// Stand-in for the tray helper (REVIEW_TRAY_COMMAND): logs what the daemon sends to FAKE_TRAY_LOG and turns lines
// appended to FAKE_TRAY_COMMANDS into clicks, so tests can drive the daemon's tray logic without a real icon.
import fs from 'node:fs';
import readline from 'node:readline';

const log = process.env.FAKE_TRAY_LOG;
const commands = process.env.FAKE_TRAY_COMMANDS;
fs.appendFileSync(log, `${JSON.stringify({ type: 'started', pid: process.pid })}\n`);
readline
  .createInterface({ input: process.stdin })
  .on('line', (line) => fs.appendFileSync(log, `${line}\n`))
  .on('close', () => process.exit(0));
process.stdout.write('{"type":"ready"}\n');

let offset = fs.existsSync(commands) ? fs.readFileSync(commands, 'utf8').length : 0; // only clicks made after this helper started
setInterval(() => {
  if (!fs.existsSync(commands)) return;
  const text = fs.readFileSync(commands, 'utf8');
  const fresh = text.slice(offset);
  offset = text.length;
  for (const line of fresh.split('\n').filter(Boolean)) process.stdout.write(`${line}\n`);
}, 100);
