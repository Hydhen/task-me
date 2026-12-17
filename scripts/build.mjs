// Builds build/review-hub.exe: one self-contained Windows executable (Node runtime + bundled code + web UI).
//   npm run build
// Test hooks: REVIEW_BUILD_VERSION, REVIEW_BUILD_OUT, REVIEW_UPDATE_PUBLIC_KEY_FILE.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { rcedit } from 'rcedit';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = process.env.REVIEW_BUILD_VERSION ?? pkg.version;
const repo = String(pkg.repository).replace(/^github:/, '');
const outDir = path.resolve(process.env.REVIEW_BUILD_OUT ?? path.join(root, 'build'));
const keyFile = process.env.REVIEW_UPDATE_PUBLIC_KEY_FILE ?? path.join(root, 'scripts', 'update-public-key.pem');
const SENTINEL = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

if (!fs.existsSync(keyFile)) {
  console.error(`No public key at ${keyFile}. Run "node scripts/gen-key.mjs" once; installed copies only accept updates signed by it.`);
  process.exit(1);
}
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error(`package.json "repository" must look like "github:owner/name", got "${pkg.repository}"`);
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const bundle = path.join(outDir, 'review-hub.cjs');

// 1. One CommonJS file: the single-executable loader runs a single script.
await esbuild.build({
  entryPoints: [path.join(root, 'src', 'cli.js')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __UPDATE_REPO__: JSON.stringify(repo),
    __UPDATE_PUBLIC_KEY__: JSON.stringify(fs.readFileSync(keyFile, 'utf8')),
    'import.meta.url': '__metaUrl', // only evaluated when running from source
  },
  banner: { js: "var __metaUrl = typeof __filename === 'string' ? require('node:url').pathToFileURL(__filename).href : undefined;" },
  logLevel: 'warning',
});

// 2. Blob = script + the web UI as assets.
const webDir = path.join(root, 'web');
const assets = Object.fromEntries(fs.readdirSync(webDir).map((f) => [`web/${f}`, path.join(webDir, f)]));
const seaConfig = path.join(outDir, 'sea-config.json');
fs.writeFileSync(seaConfig, JSON.stringify({ main: bundle, output: path.join(outDir, 'review-hub.blob'), disableExperimentalSEAWarning: true, assets }, null, 2));
run(process.execPath, ['--experimental-sea-config', seaConfig]);

// 3. Copy node.exe, give it our icon and version info, then inject the blob (resources first, so the blob is left untouched).
const exe = path.join(outDir, 'review-hub.exe');
fs.copyFileSync(process.execPath, exe);
const numericVersion = `${version.split(/[-+]/)[0]}.0`;
await rcedit(exe, {
  icon: path.join(root, 'assets', 'review-hub.ico'),
  'file-version': numericVersion,
  'product-version': numericVersion,
  'version-string': { ProductName: 'Review hub', FileDescription: 'Review hub', InternalName: 'review-hub', OriginalFilename: 'review-hub.exe', CompanyName: 'Hydhen' },
});
run(process.execPath, [path.join(root, 'node_modules', 'postject', 'dist', 'cli.js'), exe, 'NODE_SEA_BLOB', path.join(outDir, 'review-hub.blob'), '--sentinel-fuse', SENTINEL]);

// 4. Prove it boots and reports the right version.
const probe = spawnSync(exe, ['version'], { windowsHide: true, encoding: 'utf8', timeout: 30_000 });
if (probe.stdout.trim() !== version) {
  console.error(`Built exe reports "${probe.stdout.trim()}" (stderr: ${probe.stderr.trim()}), expected ${version}`);
  process.exit(1);
}
console.log(`Built ${exe} v${version} (${(fs.statSync(exe).size / 1e6).toFixed(0)} MB)`);

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) {
    console.error(`Command failed: ${path.basename(command)} ${args.join(' ')}`);
    process.exit(result.status ?? 1);
  }
}
