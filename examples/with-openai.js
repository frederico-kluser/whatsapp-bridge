/**
 * with-openai — incoming audio transcription (Whisper) + outgoing voice (TTS).
 *
 * Requires OPENAI_API_KEY. Demonstrates:
 *   - incoming voice notes arriving with `msg.audio.transcript`
 *   - sendText() sending BOTH a text and a TTS voice note (two messages)
 *   - sendVoice() sending ONLY a voice note synthesized from text
 *
 * Run:  OPENAI_API_KEY=sk-... node examples/with-openai.js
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

if (!process.env.OPENAI_API_KEY) {
  console.error('Set OPENAI_API_KEY to run this example.');
  process.exit(1);
}

const wa = new WhatsAppBridge({
  sessionPath: path.join(__dirname, '..', '.wa-session'),
  openaiApiKey: process.env.OPENAI_API_KEY,
  voiceReplies: 'always',          // every sendText also gets a voice note
  transcribeIncoming: 'always',    // always transcribe incoming audio
  voice: 'alloy',                  // OpenAI TTS voice
  downloadMedia: { audio: true, image: true },
});

wa.on('error', (err) => console.error('[error]', err.message));
wa.on('qr', async (_d, raw) => console.log('\n' + (await QRCode.toString(raw, { type: 'terminal', small: true }))));
wa.on('ready', () => console.log('✅ Ready (OpenAI STT+TTS on).'));

wa.on('message', async (msg) => {
  if (msg.fromMe) return;

  if (msg.type === 'audio') {
    const transcript = msg.audio?.transcript || '(could not transcribe)';
    console.log(`🎤 audio from ${msg.from}: "${transcript}"`);
    // Reply by voice only.
    await wa.sendVoice(msg.from, `Entendi seu áudio: ${transcript}`);
    return;
  }

  if (msg.type === 'text') {
    console.log(`💬 text from ${msg.from}: "${msg.text}"`);
    // Reply with text + voice (two messages, because voiceReplies: 'always').
    const { text, voice } = await wa.sendText(msg.from, `Você escreveu: ${msg.text}`);
    console.log(`   sent text ${text.messageId}${voice ? ` + voice ${voice.messageId}` : ''}`);
  }
});

await wa.connect();

process.on('SIGINT', async () => { await wa.cleanup(); process.exit(0); });
