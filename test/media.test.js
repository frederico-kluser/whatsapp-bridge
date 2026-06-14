/**
 * Tests for outgoing media resolution. `MessageMedia` is stubbed so we can assert
 * exactly how each input shape is turned into a MessageMedia (no temp files, no
 * whatsapp-web.js needed).
 */

import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { resolveMedia, mimeToAudioExt } from '../src/media.js';

// Minimal stand-in for whatsapp-web.js MessageMedia.
class StubMedia {
  constructor(mimetype, data, filename) {
    this.mimetype = mimetype;
    this.data = data; // base64
    this.filename = filename;
    this.via = 'constructor';
  }

  static fromFilePath(p) {
    const m = new StubMedia('detected/by-path', 'FILE_BASE64', p);
    m.via = 'fromFilePath';
    return m;
  }
}

const thisFile = fileURLToPath(import.meta.url);

describe('resolveMedia', () => {
  it('builds from a Buffer using the per-call default mimetype', () => {
    const buf = Buffer.from('hello world');
    const m = resolveMedia(StubMedia, buf, { defaultMimetype: 'audio/ogg', defaultFilename: 'a.ogg' });
    expect(m.via).toBe('constructor');
    expect(m.mimetype).toBe('audio/ogg');
    expect(m.filename).toBe('a.ogg');
    expect(m.data).toBe(buf.toString('base64'));
    expect(Buffer.from(m.data, 'base64').toString()).toBe('hello world');
  });

  it('builds from { data: Buffer, mimetype, filename }', () => {
    const buf = Buffer.from([1, 2, 3, 4]);
    const m = resolveMedia(StubMedia, { data: buf, mimetype: 'image/png', filename: 'x.png' });
    expect(m.mimetype).toBe('image/png');
    expect(m.filename).toBe('x.png');
    expect(m.data).toBe(buf.toString('base64'));
  });

  it('builds from { data: base64string, mimetype } and strips a data: URL prefix', () => {
    const base64 = Buffer.from('abc').toString('base64');
    const m1 = resolveMedia(StubMedia, { data: base64, mimetype: 'image/jpeg' });
    expect(m1.data).toBe(base64);

    const m2 = resolveMedia(StubMedia, { data: `data:image/jpeg;base64,${base64}`, mimetype: 'image/jpeg' });
    expect(m2.data).toBe(base64);
  });

  it('uses fromFilePath for an existing path string', () => {
    const m = resolveMedia(StubMedia, thisFile);
    expect(m.via).toBe('fromFilePath');
    expect(m.filename).toBe(thisFile);
  });

  it('throws for a non-existent path', () => {
    expect(() => resolveMedia(StubMedia, '/no/such/file-xyz.bin')).toThrow(/File not found/);
  });

  it('throws when an object input lacks a mimetype', () => {
    expect(() => resolveMedia(StubMedia, { data: Buffer.from('x') })).toThrow(/mimetype is required/);
  });

  it('throws for null/undefined input', () => {
    expect(() => resolveMedia(StubMedia, null)).toThrow(/required/);
    expect(() => resolveMedia(StubMedia, undefined)).toThrow(/required/);
  });

  it('throws when object data is neither Buffer nor string', () => {
    expect(() => resolveMedia(StubMedia, { data: 123, mimetype: 'image/png' })).toThrow(/Buffer or a base64/);
  });
});

describe('mimeToAudioExt', () => {
  it('maps common audio mimetypes to extensions', () => {
    expect(mimeToAudioExt('audio/ogg; codecs=opus')).toBe('ogg');
    expect(mimeToAudioExt('audio/mpeg')).toBe('mp3');
    expect(mimeToAudioExt('audio/mp4')).toBe('m4a');
    expect(mimeToAudioExt('audio/wav')).toBe('wav');
    expect(mimeToAudioExt('audio/webm')).toBe('webm');
    expect(mimeToAudioExt(undefined)).toBe('ogg');
    expect(mimeToAudioExt('application/unknown')).toBe('ogg');
  });
});
