// One-time: create the Ed25519 key pair that signs releases.
//   - the PUBLIC key is committed (scripts/update-public-key.pem) and baked into every build
//   - the PRIVATE key goes into the GitHub secret UPDATE_SIGNING_KEY and is kept nowhere else
// Usage: node scripts/gen-key.mjs [private-key-output-path]
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicPath = path.join(root, 'scripts', 'update-public-key.pem');
const privatePath = path.resolve(process.argv[2] ?? path.join(os.homedir(), '.review-hub-signing', 'update-private-key.pem'));

if (fs.existsSync(publicPath) || fs.existsSync(privatePath)) {
  console.error(`Refusing to overwrite an existing key:\n  ${fs.existsSync(publicPath) ? publicPath : privatePath}\nReplacing the key strands every installed copy: they only accept updates signed by the key they were built with.`);
  process.exit(1);
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(path.dirname(privatePath), { recursive: true });
fs.writeFileSync(privatePath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
fs.writeFileSync(publicPath, publicKey.export({ type: 'spki', format: 'pem' }));

console.log(`Public key  (commit it):   ${publicPath}`);
console.log(`Private key (keep secret): ${privatePath}`);
console.log('\nNext: add the contents of the private key file as the GitHub Actions secret UPDATE_SIGNING_KEY,');
console.log('then store the file in your password manager and delete it from disk.');
