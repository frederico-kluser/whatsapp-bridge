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
