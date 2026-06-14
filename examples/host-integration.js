/**
 * host-integration — the "brain" pattern.
 *
 * This is how you couple whatsapp-bridge into your own Node.js project: the
 * bridge handles WhatsApp; YOUR code (the `brain`) decides what to reply. The
 * sender's number (`msg.from`) is what you reply to.
 *
 * Run:  node examples/host-integration.js
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { WhatsAppBridge } from '../src/index.js';

const require = createRequire(import.meta.url);
const QRCode = require('qrcode');
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env from the project root if present (Node >= 20.12; no-op otherwise).
try { process.loadEnvFile?.(path.join(__dirname, '..', '.env')); } catch { /* no .env — fine */ }

/**
 * YOUR project. Swap this for your real logic (an LLM call, a DB lookup, etc.).
 * Receives plain text (already transcribed if it was audio) + the sender number,
 * returns the reply text.
 * @param {{ from: string, text: string }} input
 * @returns {Promise<string>}
 */
async function brain({ from, text }) {
  if (/^\s*(oi|olá|ola|hi|hello)\b/i.test(text)) {
    return `Olá! Você falou com o número ${from}. Como posso ajudar?`;
  }
  return `Você disse: "${text}" (${text.length} caracteres).`;
}

const wa = new WhatsAppBridge({
  sessionPath: path.join(__dirname, '..', '.wa-session'),
  openaiApiKey: process.env.OPENAI_API_KEY, // optional: enables audio→text + text→voice
  // voiceReplies: 'auto',                   // 'auto' (default) | 'always' | 'never'
});

wa.on('error', (err) => console.error('[error]', err.message));
wa.on('qr', async (_d, raw) => console.log('\n' + (await QRCode.toString(raw, { type: 'terminal', small: true }))));
wa.on('ready', () => console.log('✅ Bridge ready — your brain is listening.'));

wa.on('message', async (msg) => {
  if (msg.fromMe) return;

  // Normalize incoming to text: a transcript for audio, the body for text.
  const incomingText = msg.type === 'audio' ? (msg.audio?.transcript ?? '') : msg.text;
  if (!incomingText) {
    // No text we can act on (e.g. audio with no transcript because no key).
    if (msg.type === 'audio') {
      await wa.sendText(msg.from, 'Recebi seu áudio, mas não consigo transcrever agora.');
    }
    return;
  }

  const reply = await brain({ from: msg.from, text: incomingText });

  // sendText sends the text, plus a TTS voice note when an OpenAI key is set.
  await wa.sendText(msg.from, reply);
});

await wa.connect();

process.on('SIGINT', async () => { await wa.cleanup(); process.exit(0); });
