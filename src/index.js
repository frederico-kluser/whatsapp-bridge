/**
 * whatsapp-bridge — public entry point.
 *
 * A standalone WhatsApp layer for Node.js: connect (QR + persistent session),
 * receive text/audio, send text/audio/image. Your app is the brain; this is the
 * WhatsApp layer. Optional OpenAI integration adds incoming-audio transcription
 * and outgoing text→voice notes.
 *
 * @example
 * import { WhatsAppBridge } from 'whatsapp-bridge';
 * const wa = new WhatsAppBridge({ sessionPath: './.wa-session' });
 * wa.on('error', (e) => console.error(e));
 * wa.on('qr', (_dataUrl, raw) => console.log('scan this:', raw));
 * wa.on('ready', () => console.log('ready'));
 * wa.on('message', (m) => wa.sendText(m.from, `echo: ${m.text}`));
 * await wa.connect();
 *
 * @module whatsapp-bridge
 */

export { WhatsAppBridge } from './WhatsAppBridge.js';

// Pure helpers — exported for advanced hosts and testing.
export {
  extractPhoneFromId,
  resolvePhoneFromId,
  getMyOwnNumber,
  selectRecentOneToOneChats,
  mapMessageKind,
  msgStanzaId,
  quotedSegmentFromData,
  waitMatchesMessage,
} from './identifiers.js';
export { resolveMedia, mimeToAudioExt } from './media.js';
export { transcribeAudio, textToSpeech } from './openai.js';
export { findChromePath } from './chrome.js';

/**
 * Public types (JSDoc) re-exported from the package root, so consumers can write
 * `@type {import('whatsapp-bridge').IncomingMessage}` (the package's `exports`
 * map encapsulates subpaths, so importing `whatsapp-bridge/src/types.js` would
 * fail — reference the types from the root instead).
 *
 * @typedef {import('./types.js').WhatsAppStatus} WhatsAppStatus
 * @typedef {import('./types.js').WhatsAppBridgeOptions} WhatsAppBridgeOptions
 * @typedef {import('./types.js').IncomingMessage} IncomingMessage
 * @typedef {import('./types.js').IncomingAudio} IncomingAudio
 * @typedef {import('./types.js').IncomingImage} IncomingImage
 * @typedef {import('./types.js').MediaInput} MediaInput
 * @typedef {import('./types.js').SendResult} SendResult
 * @typedef {import('./types.js').SendTextResult} SendTextResult
 * @typedef {import('./types.js').RecentChat} RecentChat
 * @typedef {import('./types.js').ConversationResult} ConversationResult
 * @typedef {import('./types.js').ConversationMessage} ConversationMessage
 * @typedef {import('./types.js').LogEntry} LogEntry
 */
