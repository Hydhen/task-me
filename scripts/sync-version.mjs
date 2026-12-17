// `changeset version` raises the version in package.json only; keep package-lock.json in step so
// `npm ci` stays clean and the release workflow reads one version everywhere.
import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
if (lock.version === version && lock.packages?.['']?.version === version) process.exit(0);

lock.version = version;
if (lock.packages?.['']) lock.packages[''].version = version;
writeFileSync('package-lock.json', `${JSON.stringify(lock, null, 2)}\n`);
console.log(`package-lock.json -> ${version}`);
