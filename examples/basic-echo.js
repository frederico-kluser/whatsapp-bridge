/**
 * basic-echo — the minimal smoke test.
 *
 * Run:  node examples/basic-echo.js
 * First run prints a QR in the terminal — scan it in WhatsApp ▸ Linked devices.
 * Then send the linked number a message from another phone; it echoes back.
 *
 * If OPENAI_API_KEY is set, the echo is also sent as a voice note (the default
 * text→+voice behavior), and incoming audio arrives with a transcript.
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

const wa = new WhatsAppBridge({
  sessionPath: path.join(__dirname, '..', '.wa-session'),
  // openaiApiKey: process.env.OPENAI_API_KEY,   // picked up automatically if set
});

// ALWAYS attach an error listener (Node throws on an unhandled 'error' emit).
wa.on('error', (err) => console.error('[error]', err.message));

wa.on('qr', async (_dataUrl, raw) => {
  console.log('\n📱 Scan this QR in WhatsApp ▸ Linked devices:\n');
  console.log(await QRCode.toString(raw, { type: 'terminal', small: true }));
});

wa.on('ready', () => console.log('\n✅ Ready! Send the linked number a message…\n'));

wa.on('message', async (msg) => {
  const preview = msg.text || msg.audio?.transcript || `(${msg.type})`;
  console.log(`📩 ${msg.from} [${msg.type}]: ${preview}`);

  if (msg.fromMe) return; // don't echo your own messages

  if (msg.type === 'text') {
    await wa.sendText(msg.from, `echo: ${msg.text}`);
  } else if (msg.type === 'audio' && msg.audio?.transcript) {
    await wa.sendText(msg.from, `you said: ${msg.audio.transcript}`);
  }
});

await wa.connect();

// Clean shutdown so the session is flushed to disk.
process.on('SIGINT', async () => {
  console.log('\nShutting down…');
  await wa.cleanup();
  process.exit(0);
});
