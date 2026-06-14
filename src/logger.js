/**
 * Default structured logger — mirrors the console formatting of the Ondokai
 * source. Hosts can replace it with the `logger` option, and every entry is also
 * emitted on the `log` event.
 *
 * @module logger
 */

/**
 * @param {import('./types.js').LogEntry} entry
 */
export function defaultLogger(entry) {
  const tag = '[whatsapp-bridge]';
  if (entry.level === 'error') {
    console.error(`${tag} ❌ ${entry.message}`, entry.details ?? '');
  } else if (entry.level === 'warn') {
    console.warn(`${tag} ⚠️ ${entry.message}`, entry.details ?? '');
  } else {
    console.log(`${tag} ${entry.message}`);
  }
}
