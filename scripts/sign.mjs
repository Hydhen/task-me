// Writes <file>.sig: a detached Ed25519 signature (base64) the installed hub verifies before updating.
// Usage: UPDATE_SIGNING_KEY="<pem>" node scripts/sign.mjs <file>     (or --key-file <path>)
import crypto from 'node:crypto';
import fs from 'node:fs';

const args = process.argv.slice(2);
const keyFileFlag = args.indexOf('--key-file');
const keyFile = keyFileFlag === -1 ? null : args.splice(keyFileFlag, 2)[1];
const [file] = args;
if (!file) {
  console.error('Usage: node scripts/sign.mjs <file> [--key-file <pem>]');
  process.exit(1);
}

const pem = keyFile ? fs.readFileSync(keyFile, 'utf8') : process.env.UPDATE_SIGNING_KEY;
if (!pem) {
  console.error('No signing key: set UPDATE_SIGNING_KEY or pass --key-file');
  process.exit(1);
}

const signature = crypto.sign(null, fs.readFileSync(file), crypto.createPrivateKey(pem));
fs.writeFileSync(`${file}.sig`, signature.toString('base64'));
console.log(`Signed ${file} -> ${file}.sig`);
