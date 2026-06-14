/**
 * Session directory + Chromium profile-lock helpers.
 *
 * whatsapp-web.js (LocalAuth) launches Chromium with its userDataDir set to the
 * session dir. If a previous browser didn't exit cleanly, a leftover
 * `SingletonLock` makes EVERY subsequent launch fail with "profile in use" /
 * EBUSY. Clearing those before a fresh launch (when no client is alive) makes
 * reconnect self-healing. Ported from the Ondokai WhatsAppService, parametrized
 * by the session dir (no Electron `app.getPath`).
 *
 * @module locks
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * Chromium/Puppeteer profile lock files that may linger after a crash or an
 * incomplete destroy(). They are NOT real session data — a directory containing
 * only these is not a restorable session.
 */
export const CHROMIUM_LOCK_FILES = ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort'];

/**
 * Whether a restorable session exists in `sessionDir` (ignoring lock files).
 * @param {string} sessionDir
 * @returns {boolean}
 */
export function hasSavedSessionAt(sessionDir) {
  if (!fs.existsSync(sessionDir)) return false;
  try {
    const entries = fs.readdirSync(sessionDir).filter((e) => !CHROMIUM_LOCK_FILES.includes(e));
    return entries.length > 0;
  } catch {
    return false;
  }
}

/**
 * Removes stale Chromium singleton lock files from the profile dir. Only call
 * this when no client is alive — never while a browser is running.
 * @param {string} sessionDir
 * @param {(level: 'info'|'warn'|'error', message: string, details?: string) => void} [log]
 */
export function clearStaleChromiumLocks(sessionDir, log) {
  if (!fs.existsSync(sessionDir)) return;
  for (const name of CHROMIUM_LOCK_FILES) {
    const p = path.join(sessionDir, name);
    try {
      if (fs.existsSync(p)) {
        fs.rmSync(p, { force: true });
        log?.('info', `🧯 Removed stale Chromium lock: ${name}`);
      }
    } catch (err) {
      log?.('warn', `Could not remove lock ${name}`, err instanceof Error ? err.message : String(err));
    }
  }
}

/**
 * Deletes the whole session dir (next connect requires a fresh QR scan).
 * @param {string} sessionDir
 * @param {(level: 'info'|'warn'|'error', message: string, details?: string) => void} [log]
 */
export function deleteSavedSession(sessionDir, log) {
  if (fs.existsSync(sessionDir)) {
    try {
      fs.rmSync(sessionDir, { recursive: true, force: true });
      log?.('info', '🗑️ Saved session data deleted');
    } catch (err) {
      log?.('error', 'Failed to delete session directory', err instanceof Error ? err.message : String(err));
    }
  }
}

/**
 * Ensures a directory exists (recursive mkdir).
 * @param {string} dir
 */
export function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
