/**
 * Shared JSDoc typedefs. This file has no runtime code — it exists so editors and
 * LLM coding agents get exact contracts (hover, autocomplete, "go to type") even
 * though the package ships plain JavaScript. Reference a type from elsewhere with
 * `@type {import('./types.js').IncomingMessage}`.
 *
 * @module types
 */

/**
 * @typedef {'disconnected'|'connecting'|'qr-required'|'authenticated'|'ready'|'error'} WhatsAppStatus
 */

/**
 * @typedef {'auto'|'always'|'never'} AutoMode
 * `auto` = enabled when an OpenAI key is configured; `always` = enabled (still
 * needs a key to actually run); `never` = disabled.
 */

/**
 * @typedef {object} DownloadMediaOptions
 * @property {boolean} [audio=true]  download incoming audio into `msg.audio.buffer`
 * @property {boolean} [image=false] download incoming images into `msg.image.buffer`
 */

/**
 * @typedef {object} LogEntry
 * @property {'info'|'warn'|'error'} level
 * @property {string} message
 * @property {string} timestamp ISO-8601
 * @property {string} [details]
 */

/**
 * @typedef {object} WhatsAppBridgeOptions
 * @property {string} [sessionPath]   dir where the session (auth) persists. Default: `~/.whatsapp-bridge`.
 * @property {string} [clientId='default'] LocalAuth client id (multi-session future).
 * @property {string|null} [openaiApiKey] OpenAI key. Default: `process.env.OPENAI_API_KEY` or null. Unlocks STT + TTS.
 * @property {AutoMode} [voiceReplies='auto'] whether `sendText` also sends a TTS voice note.
 * @property {AutoMode} [transcribeIncoming='auto'] whether incoming audio is transcribed.
 * @property {string} [voice='alloy'] OpenAI TTS voice.
 * @property {string} [ttsModel='gpt-4o-mini-tts'] OpenAI TTS model.
 * @property {string} [sttModel='whisper-1'] OpenAI transcription model.
 * @property {string} [chromePath] explicit Chrome/Chromium executable. Default: auto-discovery.
 * @property {string[]} [puppeteerArgs] extra args appended to the safe defaults.
 * @property {number} [authTimeoutMs=60000] ms to wait for inject/auth.
 * @property {boolean} [autoConnect=false] auto-connect on construction if a saved session exists.
 * @property {boolean} [emitRaw=true] include the raw whatsapp-web.js Message on `msg.raw`.
 * @property {DownloadMediaOptions} [downloadMedia] realtime media download toggles.
 * @property {(entry: LogEntry) => void} [logger] custom log sink (default: console).
 */

/**
 * @typedef {object} IncomingAudio
 * @property {Buffer} buffer raw audio bytes
 * @property {string} mimetype e.g. "audio/ogg; codecs=opus"
 * @property {string} [filename]
 * @property {string} [transcript] present when an OpenAI key is configured and STT succeeded
 */

/**
 * @typedef {object} IncomingImage
 * @property {Buffer} buffer raw image bytes
 * @property {string} mimetype
 * @property {string} [filename]
 * @property {string} [caption]
 */

/**
 * @typedef {object} MessageTimestamp
 * @property {string} iso  ISO-8601
 * @property {string} date YYYY-MM-DD
 * @property {string} time HH:MM:SS
 * @property {number} epoch seconds since epoch
 */

/**
 * @typedef {object} IncomingMessage
 * @property {string} from author's phone, digits only (LID-resolved). Incoming → the counterpart; your own echo (fromMe) → YOU.
 * @property {string} counterpart the OTHER party's phone, digits only — the reply target in BOTH directions. Prefer this with sendText (or `from` after filtering `fromMe`).
 * @property {string} chatId serialized id (`@c.us` or `@lid`)
 * @property {string} text message body / media caption ('' if none)
 * @property {'text'|'audio'|'image'|'video'|'document'|'sticker'|'location'|'contact'|'other'} type
 * @property {IncomingAudio} [audio] present for audio messages when downloadMedia.audio
 * @property {IncomingImage} [image] present for image messages when downloadMedia.image
 * @property {string} messageId
 * @property {boolean} fromMe true if you sent it yourself
 * @property {string} [quotedMessageId] set when this resolved a reply-wait
 * @property {MessageTimestamp} timestamp
 * @property {unknown} [raw] the raw whatsapp-web.js Message (when emitRaw)
 */

/**
 * @typedef {Buffer | string | { data: Buffer | string, mimetype: string, filename?: string }} MediaInput
 * A `Buffer`, a filesystem path (string), or `{ data, mimetype }` (data = Buffer or base64).
 */

/**
 * @typedef {object} SendResult
 * @property {string} messageId
 * @property {string} to normalized destination digits
 * @property {string} chatId
 * @property {'text'|'image'|'audio'|'sticker'} type
 * @property {string} timestampIso
 * @property {string} [quotedMessageId]
 */

/**
 * @typedef {object} SendTextResult
 * @property {SendResult} text the text message that was sent
 * @property {SendResult|null} voice the TTS voice note, or null if not sent
 */

/**
 * @typedef {object} RecentChat
 * @property {string} chatId
 * @property {string} number resolved phone digits
 * @property {string} name
 * @property {number} timestamp seconds since epoch
 * @property {number} unreadCount
 * @property {string} lastMessagePreview
 * @property {boolean} lastMessageFromMe
 */

/**
 * @typedef {object} ConversationMessage
 * @property {string} messageId
 * @property {string} timestampIso
 * @property {string} date
 * @property {string} time
 * @property {string} senderNumber
 * @property {string} senderName
 * @property {boolean} fromMe
 * @property {'text'|'image'|'audio'|'video'|'document'|'sticker'|'location'|'contact'|'other'} kind
 * @property {string} text body (text) or transcription (audio); '' for other media
 */

/**
 * @typedef {object} ConversationResult
 * @property {string} targetNumber
 * @property {number} messageCount
 * @property {ConversationMessage[]} messages
 */

export {};
