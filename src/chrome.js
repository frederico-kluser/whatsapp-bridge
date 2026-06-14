/**
 * Cross-platform Chrome/Chromium discovery for Puppeteer.
 *
 * Ported verbatim (TS → JS) from the Ondokai WhatsAppService. whatsapp-web.js
 * drives a real headless Chromium via Puppeteer; this finds an installed binary
 * so we don't depend on Puppeteer downloading its own.
 *
 * @module chrome
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/**
 * Resolves the Chrome executable path for Puppeteer.
 *
 * Priority:
 *  1. PUPPETEER_CACHE_DIR env var cache
 *  2. Default ~/.cache/puppeteer cache
 *  3. System-installed Google Chrome / Chromium
 *
 * @returns {string | undefined} path to a Chrome binary, or undefined (Puppeteer
 *   then attempts its own resolution).
 */
export function findChromePath() {
  /** @type {string[]} */
  const candidates = [];

  // --- Strategy 1 & 2: Puppeteer cache directories ---
  const cacheDirs = [
    process.env.PUPPETEER_CACHE_DIR,
    path.join(os.homedir(), '.cache', 'puppeteer'),
  ].filter(Boolean);

  const platform = process.platform;
  const arch = process.arch;

  for (const cacheDir of cacheDirs) {
    const chromeDir = path.join(cacheDir, 'chrome');
    if (!fs.existsSync(chromeDir)) continue;

    try {
      // List version dirs (e.g., "mac_arm-146.0.7680.153") and pick the latest.
      // Numeric-aware sort, newest first — a plain lexicographic sort would rank
      // "99..." above "146..."/"100...".
      const versionDirs = fs
        .readdirSync(chromeDir)
        .filter((d) => !d.startsWith('.'))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

      for (const vDir of versionDirs) {
        let execPath;
        if (platform === 'darwin') {
          execPath = path.join(
            chromeDir, vDir, 'chrome-mac-arm64',
            'Google Chrome for Testing.app', 'Contents', 'MacOS',
            'Google Chrome for Testing',
          );
          if (!fs.existsSync(execPath)) {
            // Fallback for x64 macs
            execPath = path.join(
              chromeDir, vDir, 'chrome-mac-x64',
              'Google Chrome for Testing.app', 'Contents', 'MacOS',
              'Google Chrome for Testing',
            );
          }
        } else if (platform === 'linux') {
          execPath = path.join(chromeDir, vDir, 'chrome-linux64', 'chrome');
        } else {
          // Windows
          execPath = path.join(chromeDir, vDir, 'chrome-win64', 'chrome.exe');
        }

        if (fs.existsSync(execPath)) {
          candidates.push(execPath);
        }
      }
    } catch {
      // ignore read errors
    }
  }

  // --- Strategy 3: System Chrome ---
  if (platform === 'darwin') {
    const macPaths = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(os.homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
    ];
    for (const p of macPaths) {
      if (fs.existsSync(p)) candidates.push(p);
    }
  } else if (platform === 'linux') {
    const linuxPaths = [
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      '/snap/bin/chromium',
    ];
    for (const p of linuxPaths) {
      if (fs.existsSync(p)) candidates.push(p);
    }
  } else if (platform === 'win32') {
    const winBases = [
      process.env['PROGRAMFILES'] || 'C:\\Program Files',
      process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)',
      path.join(os.homedir(), 'AppData', 'Local'),
    ];
    for (const base of winBases) {
      const p = path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe');
      if (fs.existsSync(p)) candidates.push(p);
    }
  }

  if (candidates.length > 0) {
    return candidates[0];
  }

  console.warn(
    '[whatsapp-bridge] ⚠️ No Chrome binary found. ' +
    'Run `npx puppeteer browsers install chrome` or install Google Chrome. ' +
    `Searched caches: ${cacheDirs.join(', ')} and system paths for ${platform}/${arch}`,
  );
  return undefined;
}
