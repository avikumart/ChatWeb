/**
 * Builds the ChatWeb Manifest V3 extension into extension/dist/ using esbuild.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST = resolve(ROOT, 'dist');

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

const commonOptions = {
  bundle: true,
  sourcemap: false,
  target: ['chrome114', 'edge114', 'firefox115'],
  minify: true,
  legalComments: 'none',
  logLevel: 'info',
};

await Promise.all([
  // Background service worker (ESM module)
  esbuild.build({
    ...commonOptions,
    entryPoints: [resolve(ROOT, 'src/background/service-worker.ts')],
    outfile: resolve(DIST, 'background.js'),
    format: 'esm',
    platform: 'browser',
  }),

  // Content script (must be single self-contained IIFE for scripting.executeScript)
  esbuild.build({
    ...commonOptions,
    entryPoints: [resolve(ROOT, 'src/content/index.ts')],
    outfile: resolve(DIST, 'content.js'),
    format: 'iife',
    platform: 'browser',
  }),

  // Side panel UI
  esbuild.build({
    ...commonOptions,
    entryPoints: [resolve(ROOT, 'src/sidepanel/main.ts')],
    outfile: resolve(DIST, 'sidepanel.js'),
    format: 'iife',
    platform: 'browser',
  }),

  // Popup UI
  esbuild.build({
    ...commonOptions,
    entryPoints: [resolve(ROOT, 'src/popup/main.ts')],
    outfile: resolve(DIST, 'popup.js'),
    format: 'iife',
    platform: 'browser',
  }),
]);

// Copy manifest, icons, and static HTML/CSS assets
const staticCopies = [
  ['manifest.json', 'manifest.json'],
  ['public/icons', 'icons'],
  ['src/sidepanel/index.html', 'sidepanel.html'],
  ['src/sidepanel/styles.css', 'sidepanel.css'],
  ['src/popup/index.html', 'popup.html'],
  ['src/popup/styles.css', 'popup.css'],
];

for (const [srcRel, dstRel] of staticCopies) {
  const src = resolve(ROOT, srcRel);
  const dst = resolve(DIST, dstRel);
  if (!existsSync(src)) {
    throw new Error(`Missing build asset: ${src}`);
  }
  cpSync(src, dst, { recursive: true });
}

console.log(`Built ChatWeb extension cleanly into ${DIST}`);
