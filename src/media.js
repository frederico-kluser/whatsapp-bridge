/**
 * Outgoing media resolution + audio mime helpers.
 *
 * `resolveMedia` is the key new piece vs the Electron source: the host hands us
 * a Buffer, a filesystem path, or `{ data, mimetype }` — NOT necessarily a file
 * on disk. We build a whatsapp-web.js `MessageMedia` in-memory (no temp file).
 *
 * @module media
 */

import fs from 'node:fs';

/**
 * Picks a Whisper-friendly file extension from a media mimetype.
 * @param {string} [mime]
 * @returns {string}
 */
export function mimeToAudioExt(mime) {
  if (!mime) return 'ogg';
  if (mime.includes('ogg') || mime.includes('opus')) return 'ogg';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('webm')) return 'webm';
  return 'ogg';
}

/**
 * Builds a whatsapp-web.js `MessageMedia` from a flexible input.
 *
 * Accepts:
 *  - `Buffer`                         → uses `opts.defaultMimetype`
 *  - `string` (filesystem path)       → `MessageMedia.fromFilePath(path)`
 *  - `{ data, mimetype, filename? }`  → `data` is a Buffer or base64 string
 *
 * The `MessageMedia` class is injected (it comes from the lazily-loaded
 * whatsapp-web.js) so this function stays unit-testable with a stub.
 *
 * @param {any} MessageMedia the whatsapp-web.js MessageMedia class
 * @param {Buffer | string | { data: Buffer | string, mimetype: string, filename?: string }} input
 * @param {{ defaultMimetype?: string, defaultFilename?: string }} [opts]
 * @returns {any} a MessageMedia instance
 */
export function resolveMedia(MessageMedia, input, opts = {}) {
  if (input == null) {
    throw new Error('media input is required');
  }

  // Buffer → needs a mimetype (we use the per-call default).
  if (Buffer.isBuffer(input)) {
    return new MessageMedia(
      opts.defaultMimetype || 'application/octet-stream',
      input.toString('base64'),
      opts.defaultFilename,
    );
  }

  // String → a filesystem path.
  if (typeof input === 'string') {
    if (!fs.existsSync(input)) {
      throw new Error(`File not found: ${input}`);
    }
    return MessageMedia.fromFilePath(input);
  }

  // Object → { data, mimetype, filename }.
  if (typeof input === 'object') {
    const { data, mimetype, filename } = input;
    if (!mimetype) {
      throw new Error('media.mimetype is required when passing { data, mimetype }');
    }
    let base64;
    if (Buffer.isBuffer(data)) {
      base64 = data.toString('base64');
    } else if (typeof data === 'string') {
      // Tolerate data: URLs.
      base64 = data.replace(/^data:.*?;base64,/, '');
    } else {
      throw new Error('media.data must be a Buffer or a base64 string');
    }
    return new MessageMedia(mimetype, base64, filename);
  }

  throw new Error('Unsupported media input (expected Buffer, path string, or { data, mimetype })');
}
