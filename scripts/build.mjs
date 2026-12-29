// Build standalone executables into dist/.  Usage: npm run build
// Needs network access on the first run (official Node.js binaries, esbuild, postject).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE = 'v24.24.0';
// postject corrupts Intel macOS builds of Node 24 (dyld aborts on start), so that slice uses Node 22.
const NODE_INTEL_MAC = 'v22.24.0';
const ESBUILD = 'esbuild@0.28.2';
const POSTJECT = 'postject@1.0.0-alpha.6';
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(root, 'build', 'cache');
const work = path.join(root, 'build', 'work');
const dist = path.join(root, 'dist');
const windows = process.platform === 'win32';

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...options });
const npx = (args) => run(windows ? 'npx.cmd' : 'npx', ['--yes', ...args], { shell: windows, cwd: root });

for (const dir of [work, dist]) fs.rmSync(dir, { recursive: true, force: true });
for (const dir of [cache, work, dist]) fs.mkdirSync(dir, { recursive: true });

// ---- 1. bundle the server and the app into one script ----

const assets = {};
for (const name of fs.readdirSync(path.join(root, 'public'), { recursive: true })) {
  const file = path.join(root, 'public', name);
  if (fs.statSync(file).isFile()) assets[`/${name.split(path.sep).join('/')}`] = fs.readFileSync(file).toString('base64');
}
fs.writeFileSync(path.join(work, 'assets.json'), JSON.stringify(assets));
const bundle = path.join(dist, 'tern.cjs');
// app.js only reads import.meta.url when no embedded files are given.
npx([ESBUILD, 'scripts/entry.js', '--bundle', '--platform=node', '--format=cjs', '--target=node18',
  '--alias:tern:assets=./build/work/assets.json', '--log-override:empty-import-meta=silent',
  '--banner:js=#!/usr/bin/env node', `--outfile=${bundle}`, '--log-level=warning']);
fs.chmodSync(bundle, 0o755);

// ---- 2. download official Node.js binaries ----

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}
const checksums = new Map();

async function download(version, name) {
  const base = `https://nodejs.org/dist/${version}`;
  if (!checksums.has(version)) {
    const list = (await fetchBytes(`${base}/SHASUMS256.txt`)).toString().trim().split('\n');
    checksums.set(version, new Map(list.map((line) => line.split(/\s+/).reverse())));
  }
  const sums = checksums.get(version);
  const file = path.join(cache, `${version}-${name.replaceAll('/', '-')}`);
  const good = (buf) => createHash('sha256').update(buf).digest('hex') === sums.get(name);
  if (!fs.existsSync(file) || !good(fs.readFileSync(file))) {
    console.log(`Downloading ${name}`);
    const buf = await fetchBytes(`${base}/${name}`);
    if (!good(buf)) throw new Error(`Checksum mismatch for ${name}`);
    fs.writeFileSync(file, buf);
  }
  return file;
}

/** The node executable for a platform, plus Node's licence when the download has one. */
async function nodeBinary(target, version = NODE) {
  const dir = path.join(work, `node-${version}-${target}`);
  fs.mkdirSync(dir, { recursive: true });
  if (target.startsWith('win-')) {
    const exe = path.join(dir, 'node.exe');
    fs.copyFileSync(await download(version, `${target}/node.exe`), exe);
    return exe;
  }
  const folder = `node-${version}-${target}`;
  const archive = await download(version, `${folder}.tar.gz`);
  run('tar', ['-xzf', archive, '-C', dir, `${folder}/bin/node`, `${folder}/LICENSE`]);
  fs.copyFileSync(path.join(dir, folder, 'LICENSE'), path.join(work, 'NODE-LICENSE.txt'));
  return path.join(dir, folder, 'bin', 'node');
}

// ---- 3. inject the script into each binary ----

const host = `${windows ? 'win' : process.platform}-${process.arch}`;
const blobs = new Map();

/** The injectable script, prepared by the same Node version as the binary it goes into. */
async function blobFor(version) {
  if (blobs.has(version)) return blobs.get(version);
  const blob = path.join(work, `tern-${version}.blob`);
  const config = path.join(work, `sea-${version}.json`);
  fs.writeFileSync(config, JSON.stringify({
    main: bundle, output: blob, disableExperimentalSEAWarning: true,
    // Both must stay off so that one blob works on every platform.
    useCodeCache: false, useSnapshot: false,
  }));
  run(await nodeBinary(host, version), ['--experimental-sea-config', config]);
  blobs.set(version, blob);
  return blob;
}

async function executable(target, out, version = NODE) {
  const blob = await blobFor(version);
  console.log(`Building ${path.basename(out)}`);
  fs.copyFileSync(await nodeBinary(target, version), out);
  fs.chmodSync(out, 0o755);
  const mac = target.startsWith('darwin-');
  if (mac) run('codesign', ['--remove-signature', out]);
  npx([POSTJECT, out, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', FUSE, ...(mac ? ['--macho-segment-name', 'NODE_SEA'] : [])]);
}

const targets = [
  ['win-x64', 'tern-windows-x64', 'tern.exe'],
  ['linux-x64', 'tern-linux-x64', 'tern'],
  ['linux-arm64', 'tern-linux-arm64', 'tern'],
];
const packages = [];
for (const [target, name, file] of targets) {
  const dir = path.join(dist, name);
  fs.mkdirSync(dir);
  await executable(target, path.join(dir, file));
  packages.push(name);
}

// One macOS file for both Apple silicon and Intel. Signing needs macOS.
if (process.platform === 'darwin') {
  const slices = [];
  for (const arch of ['arm64', 'x64']) {
    const out = path.join(work, `tern-${arch}`);
    await executable(`darwin-${arch}`, out, arch === 'x64' ? NODE_INTEL_MAC : NODE);
    slices.push(out);
  }
  const dir = path.join(dist, 'tern-macos-universal');
  fs.mkdirSync(dir);
  const out = path.join(dir, 'tern');
  run('lipo', ['-create', ...slices, '-output', out]);
  run('codesign', ['--sign', '-', out]);
  packages.push('tern-macos-universal');
} else console.log('Skipping macOS: build it on a Mac.');

// ---- 4. package (archives keep the executable bit) ----

for (const name of packages) {
  fs.copyFileSync(path.join(work, 'NODE-LICENSE.txt'), path.join(dist, name, 'NODE-LICENSE.txt'));
  const env = { ...process.env, COPYFILE_DISABLE: '1' };
  // Leave macOS extended attributes out; GNU tar on Linux warns about them.
  const plain = process.platform === 'darwin' ? ['--no-xattrs'] : [];
  if (!name.includes('windows')) run('tar', [...plain, '-czf', `${name}.tar.gz`, name], { cwd: dist, env });
  else if (windows) run('tar', ['-a', '-cf', `${name}.zip`, name], { cwd: dist });
  else run('zip', ['-qr', `${name}.zip`, name], { cwd: dist });
}
console.log('\nDone. See dist/.');
