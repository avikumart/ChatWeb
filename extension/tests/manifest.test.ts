import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const DIST = resolve(ROOT, 'dist');
const ZIP_PATH = resolve(ROOT, 'chatweb-extension.zip');

describe('MV3 manifest, dist bundle, and zip package', () => {
  it('has a valid Manifest V3 manifest.json with minimal permissions and Alt+Shift+V shortcut', () => {
    const manifestPath = resolve(DIST, 'manifest.json');
    expect(existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBeTruthy();
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);

    // Minimal justified permissions
    expect(manifest.permissions).toEqual(
      expect.arrayContaining(['sidePanel', 'activeTab', 'scripting', 'storage', 'contextMenus'])
    );
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.permissions).not.toContain('history');
    expect(manifest.permissions).not.toContain('<all_urls>');

    // Keyboard shortcut
    expect(manifest.commands?.['toggle-voice-hud']?.suggested_key?.default).toBe('Alt+Shift+V');

    // No unsafe eval in CSP
    expect(manifest.content_security_policy?.extension_pages).not.toContain('unsafe-eval');
    expect(manifest.content_security_policy?.extension_pages).not.toContain('unsafe-inline');
  });

  it('references only existing files in dist/ including valid PNG icons', () => {
    const manifest = JSON.parse(readFileSync(resolve(DIST, 'manifest.json'), 'utf8'));
    const referencedFiles: string[] = [
      manifest.background.service_worker,
      manifest.side_panel.default_path,
      manifest.action.default_popup,
      'content.js',
      'sidepanel.js',
      'sidepanel.css',
      'popup.js',
      'popup.css',
      ...Object.values(manifest.icons as Record<string, string>),
      ...Object.values(manifest.action.default_icon as Record<string, string>),
    ];

    for (const rel of new Set(referencedFiles)) {
      const full = resolve(DIST, rel);
      expect(existsSync(full), `Missing file in dist: ${rel}`).toBe(true);
    }

    // Verify PNG magic signature and dimensions for 16, 32, 48, 128px icons
    for (const size of [16, 32, 48, 128]) {
      const iconPath = resolve(DIST, `icons/icon-${size}.png`);
      const buf = readFileSync(iconPath);
      expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(buf.readUInt32BE(16)).toBe(size);
      expect(buf.readUInt32BE(20)).toBe(size);
    }
  });

  it('packages chatweb-extension.zip containing manifest.json', () => {
    expect(existsSync(ZIP_PATH)).toBe(true);
    const zipBuf = readFileSync(ZIP_PATH);
    expect(zipBuf.length).toBeGreaterThan(1000);
    // ZIP local file header magic PK\x03\x04
    expect(zipBuf.readUInt32LE(0)).toBe(0x04034b50);
    // Archive central directory includes manifest.json and content.js
    expect(zipBuf.includes(Buffer.from('manifest.json'))).toBe(true);
    expect(zipBuf.includes(Buffer.from('content.js'))).toBe(true);
    expect(zipBuf.includes(Buffer.from('icons/icon-128.png'))).toBe(true);
  });
});
