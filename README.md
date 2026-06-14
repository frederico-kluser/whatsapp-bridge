# whatsapp-bridge

> A standalone, **Electron-free** WhatsApp layer for Node.js. Connect (QR + persistent
> session), **receive** text & audio, **send** text, audio & images — given a phone number.
> Your app is the brain; this is the WhatsApp layer.

Built on [`whatsapp-web.js`](https://github.com/pedroslopez/whatsapp-web.js). Optional
[OpenAI](https://platform.openai.com) integration adds **Whisper** transcription for incoming
audio and **TTS** voice notes for outgoing text — both degrade gracefully when no key is set.

> ⚠️ **Unofficial API.** `whatsapp-web.js` automates WhatsApp Web through a headless browser. It
> is **not** the official WhatsApp Business API. Use a number you control, don't spam, and accept
> that accounts *can* be banned. See [Gotchas & limits](#gotchas--limits).

This README is written to be consumed by **programming agents** (LLM coding agents) as much as by
humans: contracts are explicit, payloads are tabulated, and there's a dense
[**For programming agents**](#for-programming-agents) cheat-sheet near the end. The package ships
JSDoc `@typedef`s, so editors and agents get hover types and autocomplete even though it's plain
JavaScript.

---

## Table of contents

- [What it is / is not](#what-it-is--is-not)
- [Requirements](#requirements)
- [Install](#install)
- [Quickstart](#quickstart)
- [First-run QR login](#first-run-qr-login)
- [Core model: the brain pattern](#core-model-the-brain-pattern)
- [Receiving messages](#receiving-messages)
- [Sending messages](#sending-messages)
- [OpenAI (optional): audio in, voice out](#openai-optional-audio-in-voice-out)
- [Configuration](#configuration)
- [Events](#events)
- [API reference](#api-reference)
- [Session & lifecycle](#session--lifecycle)
- [For programming agents](#for-programming-agents)
- [Gotchas & limits](#gotchas--limits)
- [Troubleshooting](#troubleshooting)
- [Project layout](#project-layout)
- [Development](#development)
- [License & disclaimer](#license--disclaimer)

---

## What it is / is not

**It is** a small, embeddable module you `import` into your Node.js project. It owns one WhatsApp
session and exposes:

- **Connect**: QR login, persistent session (no re-scan on restart), self-healing reconnect.
- **Receive**: an `on('message')` event for every 1:1 message — **text** and **audio** (downloaded
  as a `Buffer`, optionally transcribed). The sender's number comes with it.
- **Send**: `sendText`, `sendImage`, `sendAudio`, `sendVoice` to any number.

**It is not** a chatbot framework, a multi-account manager, or the official Business API. It has no
opinion about *what* to reply — that's your "brain". Group messages are ignored by design (1:1 only).

---

## Requirements

| Requirement | Notes |
|---|---|
| **Node.js ≥ 18** | Uses global `fetch`/`FormData`/`Blob` (for OpenAI) and modern ESM. Node 20+ recommended. |
| **A real Chromium** | `whatsapp-web.js` drives headless Chrome. Provide one (see Install) — the module auto-discovers system Chrome / the Puppeteer cache, or take `chromePath`. |
| **One phone** | To scan the QR once (WhatsApp ▸ Linked devices). |
| **Disk for the session** | The auth session persists under `sessionPath`. Keep it to avoid re-scanning. |
| **`OPENAI_API_KEY`** *(optional)* | Unlocks incoming-audio transcription and text→voice replies. Everything works without it. |

This is an **ESM** package (`"type": "module"`). Import it with `import` (or dynamic `import()` from
CommonJS).

---

## Install

```bash
npm install whatsapp-bridge
# Provide a Chromium for whatsapp-web.js (once):
npx puppeteer browsers install chrome
```

> The Chromium download (~150 MB) is **not** triggered automatically on install — run the line above,
> or rely on a system-installed Google Chrome, or pass `chromePath` in the options. On Linux servers
> you may also need the usual headless-Chrome libs (e.g. `libnss3`, `libatk-1.0`, `libgbm`).

Locally from this repo:

```bash
npm install                 # installs deps (skip-able Chromium download)
npm test                    # runs the unit tests (no Chromium needed)
node examples/basic-echo.js # live smoke test (scan the QR)
```

---

## Quickstart

```js
import { WhatsAppBridge } from 'whatsapp-bridge';

const wa = new WhatsAppBridge({
  sessionPath: './.wa-session',            // where the login is persisted
  // openaiApiKey: process.env.OPENAI_API_KEY, // optional — auto-read from env too
});

// ALWAYS attach an 'error' listener (Node throws on an unhandled 'error' emit).
wa.on('error', (err) => console.error('whatsapp error:', err.message));

wa.on('qr', (dataUrl, raw) => {
  // `dataUrl` is a PNG data-URL (great for a web UI). `raw` is the QR string
  // (feed it to a terminal QR renderer). Scan in WhatsApp ▸ Linked devices.
  console.log('Scan this QR:', raw);
});

wa.on('ready', () => console.log('WhatsApp connected.'));

wa.on('message', async (msg) => {
  if (msg.fromMe) return;                  // ignore your own messages
  // msg.from = sender number. msg.text = text. msg.audio?.buffer = audio bytes.
  await wa.sendText(msg.from, `You said: ${msg.text}`);
});

await wa.connect();
```

That's the whole loop: **receive** on `message`, **reply** with `sendText(msg.from, …)`.

---

## First-run QR login

1. `await wa.connect()` → status goes `connecting`.
2. The `qr` event fires with `(dataUrl, raw)`. Render it:
   - **Web UI**: put `dataUrl` in an `<img src={dataUrl}>`.
   - **Terminal**: render `raw` with the bundled `qrcode` lib:
     ```js
     import { createRequire } from 'node:module';
     const QRCode = createRequire(import.meta.url)('qrcode');
     wa.on('qr', async (_d, raw) => console.log(await QRCode.toString(raw, { type: 'terminal', small: true })));
     ```
3. On your phone: **WhatsApp ▸ Settings ▸ Linked devices ▸ Link a device** → scan.
4. Status goes `authenticated` → `ready`. The session is saved to `sessionPath`.
5. **Next runs skip the QR** — `connect()` restores the session automatically.

---

## Core model: the brain pattern

```
WhatsApp  ──(incoming)──▶  whatsapp-bridge  ──('message' event)──▶  YOUR APP (the brain)
WhatsApp  ◀──(outgoing)──  whatsapp-bridge  ◀──(sendText/sendAudio)──  YOUR APP (the brain)
```

- To reply, use **`msg.counterpart`** (the other party's number — correct in both directions). For a
  normal incoming message `msg.from` equals it, so `sendText(msg.from, …)` also works once you've
  filtered your own echoes with `if (msg.fromMe) return`.
- The bridge never decides content. Wire `on('message')` to your logic (an LLM call, a DB lookup,
  a state machine…) and call a `send*` method with the result.

```js
wa.on('message', async (msg) => {
  if (msg.fromMe) return;
  const userText = msg.type === 'audio' ? (msg.audio?.transcript ?? '') : msg.text;
  const reply = await myBrain(userText, msg.from); // <-- your project
  await wa.sendText(msg.from, reply);
});
```

---

## Receiving messages

Attach `on('message', (msg) => …)`. **Groups are skipped** (1:1 only). One `IncomingMessage`:

| Field | Type | Notes |
|---|---|---|
| `from` | `string` | Author's phone, **digits only**, LID-resolved. Incoming → the counterpart; your own echo (`fromMe`) → **you**. |
| `counterpart` | `string` | The **other party's** phone, digits only — the reply target in both directions. Prefer this with `sendText` (or `from` after filtering `fromMe`). |
| `chatId` | `string` | Raw serialized id (`<n>@c.us` or `<surrogate>@lid`). |
| `text` | `string` | Body, or media caption, or `''`. |
| `type` | `'text' \| 'audio' \| 'image' \| 'video' \| 'document' \| 'sticker' \| 'location' \| 'contact' \| 'other'` | Coarse kind. |
| `audio?` | `{ buffer: Buffer, mimetype: string, filename?: string, transcript?: string }` | Present for `type:'audio'` when `downloadMedia.audio` (default **on**). `transcript` only when an OpenAI key is set and STT succeeds. |
| `image?` | `{ buffer: Buffer, mimetype: string, filename?: string, caption?: string }` | Present for `type:'image'` when `downloadMedia.image` (default **off**). |
| `messageId` | `string` | The message's serialized id (use it as `quotedMessageId` to reply-quote / wait-for-reply). |
| `fromMe` | `boolean` | `true` if **you** sent it (echoes of your own sends arrive too). Usually `if (msg.fromMe) return;`. |
| `quotedMessageId?` | `string` | Set when this resolved a `waitForReply`. |
| `timestamp` | `{ iso, date, time, epoch }` | ISO string, `YYYY-MM-DD`, `HH:MM:SS`, and epoch seconds. |
| `raw?` | `object` | The raw `whatsapp-web.js` Message (present when `emitRaw`, default on). Escape hatch. |

**Audio**: incoming voice notes are `audio/ogg; codecs=opus`. You always get `audio.buffer`; with an
OpenAI key you *also* get `audio.transcript`. Without a key, run your own STT on the buffer.

```js
wa.on('message', (msg) => {
  if (msg.type === 'audio') {
    const text = msg.audio.transcript ?? mySTT(msg.audio.buffer); // your fallback
    // ...
  }
});
```

---

## Sending messages

All sends take a **number** (digits incl. country code, **no `+`/spaces** — the module normalizes
and validates it's on WhatsApp).

### `sendText(to, text, opts?)` → `{ text, voice }`

Sends the text. **If an OpenAI key is configured** (and not disabled), it *also* sends a **TTS voice
note of the same text** — two messages. This is the default; control it with `opts.withVoice` or the
`voiceReplies` option.

```js
const { text, voice } = await wa.sendText('5511999999999', 'Olá!');
// text:  SendResult for the text message
// voice: SendResult for the voice note, or null if not sent (no key / disabled)

await wa.sendText(to, 'just text', { withVoice: false }); // force text-only
```

### `sendImage(to, image, opts?)` → `SendResult`

```js
await wa.sendImage(to, fs.readFileSync('pic.jpg'), { caption: 'hi' }); // Buffer
await wa.sendImage(to, './pic.jpg');                                   // file path
await wa.sendImage(to, { data: buffer, mimetype: 'image/png' });       // explicit
```

### `sendAudio(to, audio, opts?)` → `SendResult`

Sends host-provided audio **as-is** (no transcoding), as a voice note by default
(`opts.asVoiceNote`, default `true`). For a guaranteed voice-note bubble, provide **ogg/opus**
(other formats may arrive as a file attachment).

```js
await wa.sendAudio(to, oggOpusBuffer, { asVoiceNote: true });
await wa.sendAudio(to, './clip.mp3', { asVoiceNote: false }); // as an audio file
```

### `sendVoice(to, text, opts?)` → `SendResult` *(requires OpenAI key)*

Synthesizes `text` with OpenAI TTS (opus) and sends **only** a voice note.

```js
await wa.sendVoice(to, 'Esta é uma resposta em áudio.');
```

> **`MediaInput`** (for `sendImage`/`sendAudio`/`sendSticker`) is one of:
> `Buffer` · a filesystem path `string` · `{ data: Buffer | base64String, mimetype, filename? }`.
> No temp files are written — buffers go straight to `whatsapp-web.js`'s `MessageMedia`.

---

## OpenAI (optional): audio in, voice out

A single optional credential — `openaiApiKey` (or `process.env.OPENAI_API_KEY`) — unlocks two
features. Both are **best-effort and never throw**: on any failure (missing/invalid key, network,
quota) the module logs a warning and falls back.

| Direction | With a valid key | Without a key |
|---|---|---|
| **Incoming audio** | transcribed via Whisper → `msg.audio.transcript` (raw `buffer` still provided) | raw `buffer` only, no transcript |
| **Outgoing `sendText`** | sends text **+** a TTS voice note (2 messages) | sends text only (1 message) |

Why no ffmpeg: OpenAI TTS returns **opus**, exactly what a WhatsApp voice note needs — so voice
notes work with **zero native dependencies**.

Knobs (see [Configuration](#configuration)): `voiceReplies` (`'auto'|'always'|'never'`),
`transcribeIncoming` (`'auto'|'always'|'never'`), `voice`, `ttsModel`, `sttModel`. `'auto'` means
"on when a key is configured".

> **Loading the key:** Node does **not** auto-read `.env`. Either pass it explicitly
> (`new WhatsAppBridge({ openaiApiKey: '...' })`), export it, or run with `node --env-file=.env`
> (Node ≥ 20). The bundled examples load a project-root `.env` via `process.loadEnvFile()`.

---

## Configuration

`new WhatsAppBridge(options)`:

| Option | Type | Default | Purpose |
|---|---|---|---|
| `sessionPath` | `string` | `~/.whatsapp-bridge` | Where the session (auth) persists. |
| `clientId` | `string` | `'default'` | LocalAuth client id (multi-session future). |
| `openaiApiKey` | `string \| null` | `process.env.OPENAI_API_KEY` | Unlocks STT + TTS. |
| `voiceReplies` | `'auto'\|'always'\|'never'` | `'auto'` | Whether `sendText` also sends a TTS voice note. |
| `transcribeIncoming` | `'auto'\|'always'\|'never'` | `'auto'` | Whether incoming audio is transcribed. |
| `voice` | `string` | `'alloy'` | OpenAI TTS voice. |
| `ttsModel` | `string` | `'gpt-4o-mini-tts'` | OpenAI TTS model. |
| `sttModel` | `string` | `'whisper-1'` | OpenAI transcription model. |
| `chromePath` | `string` | auto-discover | Explicit Chrome/Chromium executable. |
| `puppeteerArgs` | `string[]` | `[]` | Extra args appended to the safe defaults. |
| `authTimeoutMs` | `number` | `60000` | Inject/auth timeout. |
| `autoConnect` | `boolean` | `false` | Connect on construction if a saved session exists. |
| `emitRaw` | `boolean` | `true` | Include the raw wwebjs Message on `msg.raw`. |
| `downloadMedia` | `{ audio?, image? }` | `{ audio:true, image:false }` | Realtime media download toggles. |
| `logger` | `(entry) => void` | console | Custom log sink (also emitted on `log`). |

---

## Events

`WhatsAppBridge` is an `EventEmitter`.

| Event | Payload | When |
|---|---|---|
| `qr` | `(qrDataUrl: string, qrRaw: string)` | A QR is generated/refreshed. |
| `status` | `(status, { qrCode, lastError, sessionId })` | Every state transition. `status`: `disconnected \| connecting \| qr-required \| authenticated \| ready \| error`. |
| `ready` | `()` | Authenticated and ready to send/receive. |
| `message` | `(msg: IncomingMessage)` | Any incoming (or own) 1:1 message. |
| `disconnected` | `(reason: string)` | Transport/session lost. |
| `error` | `(err: Error)` | A runtime/auth failure. **Always attach a listener.** |
| `log` | `(entry: { level, message, timestamp, details? })` | Structured diagnostics. |

> **Node rule:** an `EventEmitter` that emits `'error'` with **no** listener throws. This module
> guards that (it logs instead of crashing), but you should still attach an `error` listener.

---

## API reference

```ts
// Lifecycle
connect(): Promise<WhatsAppStatus>      // serialized + self-healing; resolves with the status
disconnect(): Promise<void>             // destroy client, KEEP the session
logout(): Promise<void>                 // destroy + WIPE the session (next connect ⇒ QR)
cleanup(): Promise<void>                // alias for disconnect (use on SIGINT/quit)

// Status
getStatus(): WhatsAppStatus
getQrCode(): string | null              // last QR (data-URL or raw fallback)
hasSavedSession(): boolean
isReady(): boolean
getSessionPath(): string
getMyNumber(): Promise<string>          // your own number (requires ready)

// Send  (to = digits incl. country code, no '+')
sendText(to, text, opts?: { withVoice?: boolean, quotedMessageId?: string }): Promise<{ text: SendResult, voice: SendResult | null }>
sendImage(to, image: MediaInput, opts?: { caption?: string, quotedMessageId?: string }): Promise<SendResult>
sendAudio(to, audio: MediaInput, opts?: { asVoiceNote?: boolean, quotedMessageId?: string }): Promise<SendResult>
sendVoice(to, text, opts?: { quotedMessageId?: string }): Promise<SendResult>   // requires OpenAI key
sendSticker(to, sticker: MediaInput, opts?: { quotedMessageId?: string }): Promise<SendResult>

// Promise-style receive (alternative to the 'message' event)
waitForMessage(timeoutMs, allowedSenderNumber?, allowFromMe?, executionId?): Promise<IncomingMessage>
waitForReply(targetNumber, quotedMessageId, timeoutMs, allowFromMe?, executionId?): Promise<IncomingMessage>
cancelWait(): void
cancelWaitsByExecution(executionId): number

// Reading history
getRecentChats(limit?: number): Promise<RecentChat[]>
getConversation(to, limit, opts?: { transcribeAudio?: boolean }): Promise<ConversationResult>
```

**`SendResult`** = `{ messageId, to, chatId, type: 'text'|'image'|'audio'|'sticker', timestampIso, quotedMessageId? }`.

Pure helpers are also exported for advanced hosts/tests: `resolveMedia`, `mimeToAudioExt`,
`waitMatchesMessage`, `resolvePhoneFromId`, `selectRecentOneToOneChats`, `msgStanzaId`,
`quotedSegmentFromData`, `mapMessageKind`, `transcribeAudio`, `textToSpeech`, `findChromePath`.

---

## Session & lifecycle

- **`connect()`** is serialized (concurrent calls await one attempt) and retries a failed launch once
  after clearing stale Chromium locks — it self-heals the "profile in use" / `SingletonLock` failures.
- **`disconnect()`** tears down the browser but **keeps** the session — the next `connect()` restores
  without a QR.
- **`logout()`** clears the session dir — the next `connect()` needs a fresh QR.
- The session lives at `getSessionPath()` (under `sessionPath`). **Persist it** (back it up / mount it
  in containers); losing it means re-scanning the QR. It contains the linked-device credentials — keep
  it private and out of git (the bundled `.gitignore` already excludes it).
- Call `cleanup()` on shutdown (e.g. `process.on('SIGINT', () => wa.cleanup())`) so auth state flushes.
- One session per `sessionPath`/`clientId`. Don't point two processes at the same dir.

---

## For programming agents

A compact, unambiguous contract for LLM coding agents integrating this module.

**Import & construct** (ESM, Node ≥18):

```js
import { WhatsAppBridge } from 'whatsapp-bridge';
const wa = new WhatsAppBridge({ sessionPath: './.wa-session', openaiApiKey: process.env.OPENAI_API_KEY });
```

**Hard rules:**

1. Always `wa.on('error', …)` before `connect()`.
2. Reply target is **`msg.from`** (digits). Numbers passed to `send*` are digits + country code, **no `+`**.
3. Filter your own echoes: `if (msg.fromMe) return;` at the top of the `message` handler.
4. `connect()` is required and async; the QR appears via the `qr` event on first run only.
5. Incoming audio: prefer `msg.audio.transcript`; it's **absent without an OpenAI key** — fall back to
   `msg.audio.buffer`.
6. `sendText` may send **two** messages (text + TTS voice) when a key is set; pass `{ withVoice: false }`
   to force text-only, or set `voiceReplies: 'never'`.
7. Media to send is a `Buffer`, a path `string`, or `{ data, mimetype }`. No temp files needed.
8. Don't run two clients on one `sessionPath`. Don't pin a WhatsApp Web version.

**Canonical recipes:**

```js
// Echo text:
wa.on('message', m => { if (!m.fromMe && m.type === 'text') wa.sendText(m.from, m.text); });

// Audio in → text out (needs OpenAI key for the transcript):
wa.on('message', async m => {
  if (m.fromMe || m.type !== 'audio') return;
  const said = m.audio.transcript ?? '(no transcript)';
  await wa.sendText(m.from, `You said: ${said}`);
});

// Text in → voice out only:
wa.on('message', m => { if (!m.fromMe && m.type === 'text') wa.sendVoice(m.from, m.text); });

// Send an image from a Buffer:
await wa.sendImage('5511999999999', imageBuffer, { caption: 'report.png' });

// Ask-and-wait (promise style):
const reply = await wa.waitForMessage(60000, '5511999999999');
```

**Types**: the package ships JSDoc `@typedef`s, re-exported from the package root. Reference them with
`@type {import('whatsapp-bridge').IncomingMessage}` (or just rely on editor inference).

---

## Gotchas & limits

- **Unofficial API → ban risk.** Not the official Business API; accounts can be banned. Don't spam,
  add delays, opt-in only. Alternatives: [Baileys](https://github.com/WhiskeySockets/Baileys),
  the official WhatsApp Cloud API.
- **Brittle to WhatsApp Web changes.** Upstream updates can break it. The module never pins a
  `webVersion` (pinning causes "Execution context destroyed" reload loops). Keep `whatsapp-web.js`
  reasonably current.
- **Needs a real Chromium.** Provision Chrome; on Linux you may need `--no-sandbox` (already set) and
  system libs. Running as root may require extra flags.
- **Single device session.** One client per `sessionPath`; a second Chromium on the same profile
  causes `SingletonLock`/EBUSY (the module serializes connects and clears stale locks).
- **LID addressing.** Modern WhatsApp Web addresses users by an opaque `@lid`, not a phone. Always use
  the resolved `msg.from` (the module maps LID→phone for you). `contact.number` is **not** reliable.
- **Number format.** Digits incl. country code, no `+`/spaces. The module normalizes and verifies the
  number is registered (`getNumberId`) before sending.
- **Audio formats.** Incoming voice notes are `audio/ogg; codecs=opus`. Outgoing audio that isn't opus
  may arrive as a *file* rather than a voice-note bubble. The OpenAI-TTS path is always opus.
- **Session dir must persist.** Losing it = re-scan QR. It holds credentials — keep it private.
- **Resource weight.** Each client is a headless Chromium (RAM/CPU). Not for massive fan-out.
- **OpenAI is best-effort.** STT/TTS silently fall back (raw audio / text-only) on any failure.

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Stuck on QR / logs out right after `ready` | A known upstream flakiness. Retry `connect()`; ensure the session dir is writable and persisted; keep `whatsapp-web.js` current. The module already avoids pinning `webVersion`. |
| "profile in use" / `SingletonLock` / EBUSY | A leftover lock from a crash. The module clears stale locks on connect — just retry. Ensure no second process uses the same `sessionPath`. |
| `Number … is not registered on WhatsApp` | The destination isn't a WhatsApp user, or the number format is wrong (use digits + country code, no `+`). |
| "Chrome not found" warning | Run `npx puppeteer browsers install chrome`, install Google Chrome, or pass `chromePath`. |
| "Execution context was destroyed" during connect | WhatsApp Web reloaded mid-init (often a pinned/stale version elsewhere). This module uses `webVersionCache: { type: 'none' }` and retries once. |
| Incoming audio has no `transcript` | No/invalid `OPENAI_API_KEY`, or `transcribeIncoming: 'never'`. The raw `buffer` is still there. |
| `sendText` only sent one message | No OpenAI key, or `withVoice: false` / `voiceReplies: 'never'`. |
| Process crashes on an error | Attach `wa.on('error', …)`. |

Turn on full logs with a custom `logger` (or read the `log` event) to see the connection state machine.

---

## Project layout

```
whatsapp-bridge/
├── src/
│   ├── index.js          # public exports (import { WhatsAppBridge } from 'whatsapp-bridge')
│   ├── WhatsAppBridge.js # the EventEmitter class: connect/receive/send + OpenAI
│   ├── identifiers.js    # pure: LID→phone, stanza ids, reply/wait matching, chat selection
│   ├── media.js          # resolveMedia (Buffer/path/{data,mimetype}) + mimeToAudioExt
│   ├── chrome.js         # cross-platform Chrome discovery
│   ├── locks.js          # session dir + Chromium lock helpers
│   ├── openai.js         # Whisper (STT) + TTS via fetch (no SDK)
│   ├── logger.js         # default console logger
│   └── types.js          # JSDoc @typedef contracts (no runtime code)
├── examples/
│   ├── basic-echo.js       # minimal: QR in terminal, echo text
│   ├── host-integration.js # the "brain" loop
│   └── with-openai.js      # STT in + TTS voice out
└── test/                   # vitest unit tests for the pure helpers (no Chromium needed)
```

---

## Development

```bash
npm test          # unit tests (pure helpers) — no Chromium/login required
npm run test:watch
node examples/basic-echo.js   # live integration test (scan the QR)
```

The live client can't be unit-tested (it needs Chromium + a phone), so the test suite covers the
pure logic (LID/stanza handling, wait matching, media resolution). Use the examples for live
verification.

---

## License & disclaimer

[MIT](./LICENSE).

This project is **not affiliated with, endorsed by, or sponsored by** WhatsApp or Meta. "WhatsApp"
is a trademark of its respective owner. Using an unofficial automation layer may violate WhatsApp's
Terms of Service and can lead to your number being banned. Use responsibly and at your own risk.
