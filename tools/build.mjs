#!/usr/bin/env node
// Builds the extension artifact for the Chrome Web Store.
//
// Current state: vanilla content scripts with no bundler — we just copy the
// runtime files into dist/, excluding the MCP server's node repo, docs, and dev files.
// When (if) we move to ESM modules in options/, this same script will
// run esbuild before copying.
//
// Usage:
//   node tools/build.mjs           # → dist/ + tweai-v<version>.zip
//   node tools/build.mjs --no-zip  # dist/ only

import { readFile, rm, mkdir, cp, readdir, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DIST = join(ROOT, 'dist');

const INCLUDE = [
  'manifest.json',
  'background.js',
  'content_script.js',
  'selectors.js',
  'dev-logger.js',
  'ad-blocker.js',
  'profile-scraper.js',
  'options.html',
  'options.js',
  'options.css',
  'styles.css',
  'icons',
  '_locales',
  'LICENSE',
];

async function readVersion() {
  const m = JSON.parse(await readFile(join(ROOT, 'manifest.json'), 'utf8'));
  return m.version;
}

async function copyTree(src, dst) {
  await cp(src, dst, { recursive: true });
}

async function zipDir(srcDir, outZip) {
  // Use the system `zip` — it is available on macOS/Linux and the GitHub Actions
  // runner. No extra deps: adding a JS zip library for a single operation
  // isn't worth it.
  await new Promise((resolve, reject) => {
    const proc = spawn('zip', ['-r', outZip, '.'], { cwd: srcDir, stdio: 'inherit' });
    proc.on('exit', code => (code === 0 ? resolve() : reject(new Error(`zip exit ${code}`))));
    proc.on('error', reject);
  });
}

async function main() {
  const version = await readVersion();
  const wantZip = !process.argv.includes('--no-zip');

  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  for (const name of INCLUDE) {
    const src = join(ROOT, name);
    const dst = join(DIST, name);
    try {
      await stat(src);
    } catch {
      console.warn(`[build] skip missing: ${name}`);
      continue;
    }
    await copyTree(src, dst);
  }

  console.log(`[build] dist/ ready — version ${version}`);
  const entries = await readdir(DIST);
  console.log(`[build] ${entries.length} top-level entries`);

  if (wantZip) {
    const zipPath = join(ROOT, `tweai-v${version}.zip`);
    await rm(zipPath, { force: true });
    await zipDir(DIST, zipPath);
    const s = await stat(zipPath);
    console.log(`[build] wrote ${zipPath} (${(s.size / 1024).toFixed(1)} KB)`);
  }
}

main().catch(e => {
  console.error('[build] failed:', e);
  process.exit(1);
});
