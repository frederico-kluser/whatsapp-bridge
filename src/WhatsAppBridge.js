/**
 * WhatsAppBridge — a standalone, Electron-free WhatsApp layer for Node.js.
 *
 * Ported from the Ondokai Electron app's WhatsAppService (the proven connection
 * resilience, LID phone resolution, number normalization, and wait machinery),
 * with the IPC bridge replaced by an idiomatic Node `EventEmitter` API and an
 * always-on `message` relay. Optional OpenAI integration adds Whisper STT for
 * incoming audio and TTS voice notes for outgoing text.
 *
 * @module WhatsAppBridge
 */

import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';

import { findChromePath } from './chrome.js';
import {
  extractPhoneFromId,
  resolvePhoneFromId,
  getMyOwnNumber,
  selectRecentOneToOneChats,
  mapMessageKind,
  msgStanzaId,
  quotedSegmentFromData,
  waitMatchesMessage,
} from './identifiers.js';
import { resolveMedia, mimeToAudioExt } from './media.js';
import {
  CHROMIUM_LOCK_FILES,
  hasSavedSessionAt,
  clearStaleChromiumLocks,
  deleteSavedSession,
  ensureDir,
} from './locks.js';
import { defaultLogger } from './logger.js';
import { transcribeAudio, textToSpeech } from './openai.js';

// CJS resolution for the CommonJS deps. createRequire resolves from THIS file's
// location, traversing node_modules normally (works in a plain ESM package).
const require = createRequire(import.meta.url);

/** ms to let Chromium fully exit (release the profile lock) after destroy/logout. */
const BROWSER_SETTLE_MS = 400;
/** max wait for the `ready` event before an operation gives up. */
const READY_TIMEOUT_MS = 60_000;
/** clear a corrupted session only after this many consecutive auth failures. */
const MAX_AUTH_FAILURES_BEFORE_WIPE = 3;

/**
 * @typedef {import('./types.js').WhatsAppStatus} WhatsAppStatus
 * @typedef {import('./types.js').WhatsAppBridgeOptions} WhatsAppBridgeOptions
 * @typedef {import('./types.js').IncomingMessage} IncomingMessage
 * @typedef {import('./types.js').MediaInput} MediaInput
 * @typedef {import('./types.js').SendResult} SendResult
 * @typedef {import('./types.js').SendTextResult} SendTextResult
 * @typedef {import('./types.js').LogEntry} LogEntry
 * @typedef {import('./types.js').RecentChat} RecentChat
 * @typedef {import('./types.js').ConversationResult} ConversationResult
 */

/**
 * The WhatsApp layer. Construct it, attach listeners (always attach `error`),
 * then `connect()`.
 *
 * Events: `qr` (dataUrl, rawString), `ready`, `status` (status, info),
 * `message` (IncomingMessage), `disconnected` (reason), `error` (Error),
 * `log` (LogEntry).
 *
 * @extends EventEmitter
 */
export class WhatsAppBridge extends EventEmitter {
  /** @param {WhatsAppBridgeOptions} [options] */
  constructor(options = {}) {
    super();
    // Ready-gating registers transient 'status' listeners; together with the
    // host's own listeners they can exceed the default 10. Raise the ceiling so
    // a burst of pre-ready operations doesn't trigger a false MaxListeners warning.
    this.setMaxListeners(50);

    const sessionPath = options.sessionPath || path.join(os.homedir(), '.whatsapp-bridge');
    const clientId = options.clientId || 'default';

    /** @type {Required<Omit<WhatsAppBridgeOptions, 'chromePath'>> & { chromePath?: string }} */
    this._opts = {
      sessionPath,
      clientId,
      openaiApiKey: options.openaiApiKey ?? process.env.OPENAI_API_KEY ?? null,
      voiceReplies: options.voiceReplies || 'auto',
      transcribeIncoming: options.transcribeIncoming || 'auto',
      voice: options.voice || 'alloy',
      ttsModel: options.ttsModel || 'gpt-4o-mini-tts',
      sttModel: options.sttModel || 'whisper-1',
      chromePath: options.chromePath,
      puppeteerArgs: options.puppeteerArgs || [],
      authTimeoutMs: options.authTimeoutMs ?? 60_000,
      autoConnect: options.autoConnect ?? false,
      emitRaw: options.emitRaw ?? true,
      downloadMedia: {
        audio: options.downloadMedia?.audio ?? true,
        image: options.downloadMedia?.image ?? false,
      },
      logger: options.logger || defaultLogger,
    };

    // Session directory layout (mirrors LocalAuth: <dataDir>/session-<clientId>).
    this._dataDir = path.join(sessionPath, 'whatsapp-sessions');
    this._sessionDir = path.join(this._dataDir, `session-${clientId}`);

    // Runtime state.
    /** @type {any} */ this._client = null;
    /** @type {WhatsAppStatus} */ this._status = 'disconnected';
    /** @type {string|null} */ this._qrCode = null;
    /** @type {string|null} */ this._lastError = null;
    /** @type {Promise<void>|null} */ this._connectInFlight = null;
    this._consecutiveAuthFailures = 0;
    // Bumped by connect()/disconnect()/logout() so an in-flight connect can detect
    // it was superseded (e.g. disconnect during the QR handshake) and NOT retry.
    this._connectGen = 0;

    // whatsapp-web.js classes (lazy-loaded on connect).
    /** @type {any} */ this._wwjs = null;

    // Pending one-shot waits (waitForMessage / waitForReply).
    /** @type {Map<number, any>} */ this._pendingWaits = new Map();
    this._nextWaitId = 1;

    // Bind the log helper once so it can be passed to lock helpers.
    this._log = this._emitLog.bind(this);

    if (this._opts.autoConnect && this.hasSavedSession()) {
      // Best-effort; never rejects out of the constructor.
      this._autoConnectWithRetry().catch(() => {});
    }
  }

  // ==========================================================================
  // Logging / status
  // ==========================================================================

  /**
   * @param {'info'|'warn'|'error'} level
   * @param {string} message
   * @param {string} [details]
   */
  _emitLog(level, message, details) {
    /** @type {LogEntry} */
    const entry = { level, message, timestamp: new Date().toISOString(), details };
    try {
      this._opts.logger(entry);
    } catch {
      // ignore logger errors
    }
    // `log` is a normal event; a throwing listener shouldn't break the service.
    try {
      this.emit('log', entry);
    } catch {
      // ignore listener errors
    }
  }

  /**
   * Emits the `error` event when someone is listening; otherwise logs (so a host
   * that forgot to attach `error` doesn't crash the process, while still being
   * told to attach one in the README).
   * @param {Error} err
   */
  _emitError(err) {
    if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    } else {
      this._emitLog('error', err?.message || String(err), err?.stack);
    }
  }

  /**
   * @param {WhatsAppStatus} status
   * @param {string|null} [qr]
   * @param {string|null} [error]
   */
  _updateStatus(status, qr, error) {
    this._status = status;
    if (qr !== undefined) this._qrCode = qr;
    if (error !== undefined) this._lastError = error;
    this._emitLog(error ? 'error' : 'info', `🔄 Status → ${status}`, error ?? undefined);
    try {
      this.emit('status', status, {
        qrCode: this._qrCode,
        lastError: this._lastError,
        sessionId: this._opts.clientId,
      });
    } catch {
      // ignore listener errors
    }
  }

  // ==========================================================================
  // whatsapp-web.js loading + client creation
  // ==========================================================================

  /** @returns {boolean} whether whatsapp-web.js is loaded */
  _ensureWwjs() {
    if (this._wwjs) return true;
    try {
      this._emitLog('info', '📦 Loading whatsapp-web.js...');
      const wwjs = require('whatsapp-web.js');
      this._wwjs = { Client: wwjs.Client, LocalAuth: wwjs.LocalAuth, MessageMedia: wwjs.MessageMedia };
      this._emitLog('info', '✅ whatsapp-web.js loaded');
      return true;
    } catch (err) {
      this._emitLog('error', 'Failed to load whatsapp-web.js', err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  /** Builds a fresh client with LocalAuth + Puppeteer config and wires events. */
  _createClient() {
    const chromePath = this._opts.chromePath || findChromePath();
    this._emitLog('info', chromePath ? `🌐 Chrome: ${chromePath}` : '🌐 No Chrome found — Puppeteer will use its own');

    const { Client, LocalAuth } = this._wwjs;
    this._client = new Client({
      authStrategy: new LocalAuth({ clientId: this._opts.clientId, dataPath: this._dataDir }),
      puppeteer: {
        headless: true,
        executablePath: chromePath,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          ...this._opts.puppeteerArgs,
        ],
      },
      // Always load the CURRENT WhatsApp Web build. NEVER pin a webVersion: a
      // stale pin makes WhatsApp force a reload mid-inject ("Execution context
      // was destroyed") → init fails → falls back to QR and loses the login.
      webVersionCache: { type: 'none' },
      authTimeoutMs: this._opts.authTimeoutMs,
    });

    const c = this._client;

    c.on('loading_screen', (percent, message) => {
      this._emitLog('info', `⏳ Loading WhatsApp Web: ${percent}% — ${message}`);
    });

    c.on('qr', async (qr) => {
      this._emitLog('info', '📱 QR code generated — scan with your phone');
      let dataUrl = qr;
      try {
        const QRCode = require('qrcode');
        dataUrl = await QRCode.toDataURL(qr, { width: 256, margin: 2 });
      } catch {
        // fall back to the raw QR string
      }
      this._updateStatus('qr-required', dataUrl, null);
      try {
        this.emit('qr', dataUrl, qr);
      } catch {
        // ignore listener errors
      }
    });

    c.on('authenticated', () => {
      this._emitLog('info', '🔑 Session authenticated');
      this._updateStatus('authenticated', null, null);
    });

    c.on('ready', () => {
      this._emitLog('info', '✅ WhatsApp client is ready');
      this._consecutiveAuthFailures = 0;
      this._updateStatus('ready', null, null);
      try {
        this.emit('ready');
      } catch {
        // ignore listener errors
      }
    });

    c.on('auth_failure', (msg) => {
      this._consecutiveAuthFailures += 1;
      if (this._consecutiveAuthFailures >= MAX_AUTH_FAILURES_BEFORE_WIPE) {
        this._emitLog('error', `Authentication failed ${this._consecutiveAuthFailures}× — clearing session`, msg);
        deleteSavedSession(this._sessionDir, this._log);
        this._consecutiveAuthFailures = 0;
        this._updateStatus('error', null, `Authentication failed: ${msg}. Session cleared — connect again to scan a new QR.`);
        this._emitError(new Error(`WhatsApp authentication failed: ${msg}`));
      } else {
        this._emitLog('warn', `Authentication failed (${this._consecutiveAuthFailures}/${MAX_AUTH_FAILURES_BEFORE_WIPE}) — keeping session, will retry`, msg);
        this._updateStatus('error', null, `Authentication failed: ${msg}. Retrying without clearing session…`);
      }
    });

    c.on('disconnected', (reason) => {
      this._emitLog('warn', `Disconnected: ${reason}`);
      const normalized = String(reason ?? '').toUpperCase();
      if (normalized.includes('LOGOUT') || normalized.includes('UNPAIRED')) {
        this._emitLog('info', '🚪 Device logged out / unpaired — clearing saved session');
        deleteSavedSession(this._sessionDir, this._log);
      }
      this._updateStatus('disconnected', null, `Disconnected: ${reason}`);
      this._client = null;
      try {
        this.emit('disconnected', String(reason ?? ''));
      } catch {
        // ignore listener errors
      }
    });

    c.on('change_state', (state) => {
      this._emitLog('info', `🔀 Connection state: ${state}`);
      const normalized = String(state ?? '').toUpperCase();
      if (normalized === 'CONFLICT') {
        this._emitLog('warn', '⚠️ CONFLICT — another session took over; attempting to resume control');
        try {
          this._client?.resetState?.();
        } catch (err) {
          this._emitLog('warn', 'resetState() failed', err instanceof Error ? err.message : String(err));
        }
      } else if (normalized === 'UNPAIRED' || normalized === 'UNPAIRED_IDLE') {
        this._emitLog('info', '🚪 Device unpaired — clearing saved session');
        deleteSavedSession(this._sessionDir, this._log);
      }
    });

    // Listen on `message_create` (not `message`) so we can also observe messages
    // you send yourself (the `message` event never fires for fromMe). The fromMe
    // gate for waits lives in waitMatchesMessage.
    c.on('message_create', (msg) => {
      this._handleIncomingMessage(msg).catch((err) => {
        this._emitLog('warn', 'Incoming message handler error', err instanceof Error ? err.message : String(err));
      });
    });
  }

  /** Destroys the current client and waits for Chromium to release the profile lock. */
  async _destroyClient() {
    if (!this._client) return;
    const c = this._client;
    this._client = null; // null first so the 'disconnected' handler is a no-op
    try {
      await c.destroy();
    } catch (err) {
      this._emitLog('warn', 'Error destroying client', err instanceof Error ? err.message : String(err));
    }
    await new Promise((resolve) => setTimeout(resolve, BROWSER_SETTLE_MS));
  }

  // ==========================================================================
  // Connect / disconnect / logout
  // ==========================================================================

  /**
   * Connect (and authenticate) the WhatsApp client.
   *
   * Serialized: if a connect is already in flight, the same promise is returned
   * so we never launch a second Chromium on the same profile (the root cause of
   * intermittent SingletonLock/EBUSY reconnect failures).
   *
   * @returns {Promise<WhatsAppStatus>} the status after the attempt
   */
  async connect() {
    if (this._client && (this._status === 'ready' || this._status === 'connecting'
      || this._status === 'authenticated' || this._status === 'qr-required')) {
      this._emitLog('info', `↩️ Connect skipped — already ${this._status}`);
      return this._status;
    }

    if (this._connectInFlight) {
      this._emitLog('info', '↩️ Connect already in flight — awaiting existing attempt');
      await this._connectInFlight;
      return this._status;
    }

    this._connectInFlight = this._doConnect();
    try {
      await this._connectInFlight;
    } finally {
      this._connectInFlight = null;
    }
    return this._status;
  }

  /** The real connect work (guarded by `_connectInFlight`). Retries launch once. */
  async _doConnect() {
    const myGen = ++this._connectGen;
    if (!this._ensureWwjs()) {
      this._updateStatus('error', null, 'whatsapp-web.js not available');
      return;
    }

    if (this._client) {
      this._emitLog('info', '🧹 Destroying previous client...');
      await this._destroyClient();
    }

    ensureDir(this._dataDir);
    this._emitLog('info', `📂 Session data path: ${this._dataDir}`);
    this._emitLog(
      'info',
      `🔌 Login attempt — savedSession=${this.hasSavedSession()}, ` +
      `chrome=${this._opts.chromePath || findChromePath() || 'puppeteer-bundled'}, profile=${this._sessionDir}`,
    );
    this._updateStatus('connecting', null, null);

    try {
      clearStaleChromiumLocks(this._sessionDir, this._log);
      this._createClient();
      this._emitLog('info', this.hasSavedSession()
        ? '🔄 Restoring saved session — QR scan should not be required'
        : '🆕 No saved session — QR scan will be required');
      await this._client.initialize();
    } catch (err) {
      // If disconnect()/logout() (or a newer connect) ran while we were
      // initializing, the browser was torn down on purpose — don't treat the
      // resulting "Target closed" as a login failure, and don't retry.
      if (this._connectGen !== myGen) {
        this._emitLog('info', '↩️ Connect superseded (disconnect/logout) — aborting attempt');
        return;
      }
      const summary = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      const details = err instanceof Error ? err.stack : undefined;
      this._emitLog('error', `🔴 WhatsApp login failed (attempt 1/2): ${summary} — cleaning locks and retrying...`, details);
      await this._destroyClient();
      clearStaleChromiumLocks(this._sessionDir, this._log);
      // Let any in-flight WhatsApp Web reload/navigation settle before relaunch.
      await new Promise((resolve) => setTimeout(resolve, 800));
      if (this._connectGen !== myGen) {
        this._emitLog('info', '↩️ Connect superseded during retry settle — aborting attempt');
        return;
      }
      try {
        this._createClient();
        this._emitLog('info', '⏳ Re-initializing WhatsApp Web (retry)...');
        await this._client.initialize();
        this._emitLog('info', '✅ Login recovered on retry');
      } catch (err2) {
        if (this._connectGen !== myGen) {
          this._emitLog('info', '↩️ Connect superseded during retry — aborting attempt');
          return;
        }
        const summary2 = err2 instanceof Error ? `${err2.name}: ${err2.message}` : String(err2);
        const details2 = err2 instanceof Error ? err2.stack : undefined;
        this._emitLog('error', `🔴 WhatsApp login failed (attempt 2/2): ${summary2}. Session left intact for next try.`, details2);
        this._updateStatus('error', null, summary2);
        await this._destroyClient();
        this._emitError(err2 instanceof Error ? err2 : new Error(summary2));
      }
    }
  }

  /** Best-effort startup auto-connect with a few retries (used by `autoConnect`). */
  async _autoConnectWithRetry() {
    const MAX = 3;
    const DELAY = 1000;
    for (let attempt = 1; attempt <= MAX; attempt++) {
      try {
        await this.connect();
      } catch (err) {
        this._emitLog('warn', `Auto-connect attempt ${attempt}/${MAX} failed`, err instanceof Error ? err.message : String(err));
      }
      if (this._status !== 'disconnected' && this._status !== 'error') return;
      if (attempt < MAX) await new Promise((resolve) => setTimeout(resolve, DELAY));
    }
  }

  /** Disconnect and destroy the client. Keeps the saved session (reconnect = no QR). */
  async disconnect() {
    this._emitLog('info', '🔌 Disconnecting...');
    this._connectGen++; // invalidate any in-flight connect so it won't retry
    this._rejectWaits(() => true, 'WhatsApp session disconnected');
    await this._destroyClient();
    this._updateStatus('disconnected', null, null);
  }

  /** Fully log out — clears the saved session so the next connect needs a QR scan. */
  async logout() {
    this._emitLog('info', '🚪 Logging out — clearing saved session...');
    this._connectGen++; // invalidate any in-flight connect so it won't retry
    this._rejectWaits(() => true, 'WhatsApp session logged out');

    if (this._client) {
      try {
        await this._client.logout();
        this._emitLog('info', '✅ Client logged out and session cleared');
      } catch (err) {
        this._emitLog('warn', 'client.logout() failed; cleaning session manually', err instanceof Error ? err.message : String(err));
        deleteSavedSession(this._sessionDir, this._log);
      }
      await this._destroyClient();
    } else {
      deleteSavedSession(this._sessionDir, this._log);
    }

    clearStaleChromiumLocks(this._sessionDir, this._log);
    this._updateStatus('disconnected', null, null);
  }

  /** Alias for `disconnect()` — clean shutdown (e.g. on SIGINT / app quit). */
  async cleanup() {
    try {
      await this.disconnect();
    } catch (err) {
      this._emitLog('error', 'Error during cleanup', err instanceof Error ? err.message : String(err));
    }
  }

  // ==========================================================================
  // Status accessors
  // ==========================================================================

  /** @returns {WhatsAppStatus} */
  getStatus() {
    return this._status;
  }

  /** @returns {string|null} the last QR as a data-URL (or raw string fallback) */
  getQrCode() {
    return this._qrCode;
  }

  /** @returns {boolean} whether a restorable session exists on disk */
  hasSavedSession() {
    return hasSavedSessionAt(this._sessionDir);
  }

  /** @returns {boolean} */
  isReady() {
    return this._status === 'ready' && !!this._client;
  }

  /** @returns {string} the absolute path where the session is persisted */
  getSessionPath() {
    return this._sessionDir;
  }

  /**
   * The logged-in user's own phone number.
   * @returns {Promise<string>}
   */
  async getMyNumber() {
    await this._ensureReady();
    const wid = this._client?.info?.wid;
    if (!wid) throw new Error('WhatsApp client info not available. Ensure WhatsApp is connected.');
    const myNumber = wid.user || wid._serialized?.replace('@c.us', '') || '';
    if (!myNumber) throw new Error('Could not determine your WhatsApp phone number.');
    return myNumber;
  }

  // ==========================================================================
  // Ready gating
  // ==========================================================================

  /** Ensures a live, ready session before an operation (auto-connects if able). */
  async _ensureReady() {
    if (this._status === 'ready' && this._client) return;

    if (this._status === 'connecting' || this._status === 'authenticated' || this._status === 'qr-required') {
      this._emitLog('info', '⏳ Session is initializing, waiting for ready...');
      return this._waitForReadyEvent();
    }

    if (this._status === 'disconnected' && this.hasSavedSession()) {
      this._emitLog('info', '🔄 Auto-connecting using saved session...');
      try {
        await this.connect();
      } catch (err) {
        this._emitLog('error', 'Auto-connect failed', err instanceof Error ? err.message : String(err));
      }
      return this._waitForReadyEvent();
    }

    throw new Error(
      `WhatsApp session is not ready (status: ${this._status}). ` +
      'Call connect() and scan the QR first.',
    );
  }

  /** @returns {Promise<void>} resolves on `ready`, rejects on error/disconnect/timeout */
  _waitForReadyEvent() {
    return new Promise((resolve, reject) => {
      if (this._status === 'ready' && this._client) {
        resolve();
        return;
      }
      if (this._status === 'error' || this._status === 'disconnected') {
        reject(new Error(
          `WhatsApp session failed to connect (status: ${this._status}` +
          `${this._lastError ? `, error: ${this._lastError}` : ''}).`,
        ));
        return;
      }

      const onStatus = (status) => {
        if (status === 'ready') {
          cleanup();
          resolve();
        } else if (status === 'error' || status === 'disconnected') {
          cleanup();
          reject(new Error(
            `WhatsApp session failed to connect (status: ${status}` +
            `${this._lastError ? `, error: ${this._lastError}` : ''}).`,
          ));
        }
      };

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(
          `WhatsApp session did not become ready within ${READY_TIMEOUT_MS / 1000}s ` +
          `(status: ${this._status}).`,
        ));
      }, READY_TIMEOUT_MS);

      const cleanup = () => {
        clearTimeout(timer);
        this.off('status', onStatus);
      };

      this.on('status', onStatus);
    });
  }

  // ==========================================================================
  // Incoming messages: always-on `message` relay + one-shot waits
  // ==========================================================================

  /** @param {any} msg the raw whatsapp-web.js Message */
  async _handleIncomingMessage(msg) {
    // Counterpart = the "other side": sender (incoming) or recipient (fromMe).
    const counterpartId = (msg.fromMe ? msg.to : msg.from) || msg.from || '';

    // Skip group chats (carry the @g.us suffix).
    if (String(counterpartId).endsWith('@g.us')) return;

    let counterpartNumber = '';
    try {
      counterpartNumber = await resolvePhoneFromId(this._client, counterpartId);
    } catch {
      counterpartNumber = extractPhoneFromId(counterpartId);
    }
    const normalizedCounterpart = counterpartNumber.replace(/[^0-9]/g, '');
    const senderNumber = msg.fromMe ? (getMyOwnNumber(this._client) || counterpartNumber) : counterpartNumber;
    const timestamp = msg.timestamp ? new Date(msg.timestamp * 1000) : new Date();
    const shared = { counterpartId, normalizedCounterpart, senderNumber, timestamp };

    // Build the rich IncomingMessage at most ONCE (one media download + one
    // transcription), shared between the waits and the relay.
    /** @type {IncomingMessage|null} */
    let built = null;
    const buildOnce = async () => {
      if (!built) built = await this._buildIncomingMessage(msg, shared);
      return built;
    };

    // 1) Resolve any pending one-shot waits first (latency-sensitive).
    if (this._pendingWaits.size > 0) {
      await this._resolveWaits(msg, shared, buildOnce);
    }

    // 2) Always-on relay: emit `message` for every non-group message.
    if (this.listenerCount('message') > 0) {
      try {
        this.emit('message', await buildOnce());
      } catch (err) {
        this._emitLog('warn', 'Failed to build incoming message', err instanceof Error ? err.message : String(err));
      }
    }
  }

  /**
   * Builds the rich IncomingMessage, downloading audio/image (and transcribing
   * audio when an OpenAI key is configured) per the downloadMedia options.
   * @param {any} msg
   * @param {{ counterpartId: string, normalizedCounterpart: string, senderNumber: string, timestamp: Date }} shared
   * @returns {Promise<IncomingMessage>}
   */
  async _buildIncomingMessage(msg, { counterpartId, normalizedCounterpart, senderNumber, timestamp }) {
    const type = mapMessageKind(msg.type);
    /** @type {IncomingMessage} */
    const incoming = {
      from: senderNumber,
      counterpart: normalizedCounterpart,
      chatId: counterpartId,
      text: msg.body || '',
      type,
      messageId: msg.id?._serialized || msg.id?.id || String(msg.id),
      fromMe: !!msg.fromMe,
      timestamp: {
        iso: timestamp.toISOString(),
        date: timestamp.toISOString().split('T')[0],
        time: timestamp.toISOString().split('T')[1].split('.')[0],
        epoch: msg.timestamp || Math.floor(timestamp.getTime() / 1000),
      },
    };

    if (this._opts.emitRaw) incoming.raw = msg;

    const dl = this._opts.downloadMedia;

    if (type === 'audio' && dl.audio && msg.hasMedia) {
      try {
        const media = await msg.downloadMedia();
        if (media?.data) {
          incoming.audio = {
            buffer: Buffer.from(media.data, 'base64'),
            mimetype: media.mimetype || 'audio/ogg',
            filename: media.filename || `audio.${mimeToAudioExt(media.mimetype)}`,
          };
          if (this._shouldTranscribe()) {
            const transcript = await this._safeTranscribe(incoming.audio);
            if (transcript) incoming.audio.transcript = transcript;
          }
        }
      } catch (err) {
        this._emitLog('warn', 'Audio download failed', err instanceof Error ? err.message : String(err));
      }
    }

    if (type === 'image' && dl.image && msg.hasMedia) {
      try {
        const media = await msg.downloadMedia();
        if (media?.data) {
          incoming.image = {
            buffer: Buffer.from(media.data, 'base64'),
            mimetype: media.mimetype || 'image/jpeg',
            filename: media.filename,
            caption: msg.body || '',
          };
        }
      } catch (err) {
        this._emitLog('warn', 'Image download failed', err instanceof Error ? err.message : String(err));
      }
    }

    return incoming;
  }

  /**
   * Resolves matching one-shot waits for an incoming message.
   * @param {any} msg
   * @param {{ counterpartId: string, normalizedCounterpart: string, senderNumber: string, timestamp: Date }} shared
   * @param {() => Promise<IncomingMessage>} buildOnce memoized rich-message builder (shared with the relay)
   */
  async _resolveWaits(msg, shared, buildOnce) {
    let quotedSegResolved = false;
    let quotedSeg = '';
    const resolveQuotedSeg = async () => {
      if (quotedSegResolved) return quotedSeg;
      quotedSegResolved = true;
      quotedSeg = quotedSegmentFromData(msg?._data);
      if (!quotedSeg && (msg.hasQuotedMsg || msg?._data?.quotedMsg)) {
        try {
          const quoted = await msg.getQuotedMessage();
          quotedSeg = msgStanzaId(quoted?.id?._serialized || quoted?.id?.id || '').toLowerCase();
        } catch (err) {
          this._emitLog('warn', `getQuotedMessage failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return quotedSeg;
    };

    for (const wait of [...this._pendingWaits.values()]) {
      if (!this._pendingWaits.has(wait.id)) continue;

      let quotedSegForWait = '';
      if (wait.quotedMessageId) {
        quotedSegForWait = await resolveQuotedSeg();
        if (!this._pendingWaits.has(wait.id)) continue;
      }

      const verdict = waitMatchesMessage(wait, {
        fromMe: !!msg.fromMe,
        normalizedCounterpart: shared.normalizedCounterpart,
        quotedSeg: quotedSegForWait,
      });

      if (!verdict.match) {
        this._emitLog('info', `⏭️ Wait #${wait.id} skipped: ${verdict.reason}`);
        continue;
      }

      const incoming = await buildOnce();
      const result = { ...incoming, quotedMessageId: wait.quotedMessageId };
      this._pendingWaits.delete(wait.id);
      clearTimeout(wait.timer);
      this._emitLog('info', `📩 Message resolves wait #${wait.id}`);
      wait.resolve(result);
    }
  }

  /**
   * Wait for a single incoming direct message (one-shot). Concurrent waits
   * coexist; one message resolves all matching waits.
   * @param {number} timeoutMs
   * @param {string} [allowedSenderNumber] only resolve for this counterpart (digits)
   * @param {boolean} [allowFromMe] also resolve on messages you send yourself
   * @param {string} [executionId] tag for scoped cancellation
   * @returns {Promise<IncomingMessage>}
   */
  async waitForMessage(timeoutMs, allowedSenderNumber, allowFromMe, executionId) {
    await this._ensureReady();
    return new Promise((resolve, reject) => {
      const waitId = this._nextWaitId++;
      const timer = setTimeout(() => {
        if (this._pendingWaits.delete(waitId)) {
          reject(new Error(`WhatsApp message wait timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      const normalizedFilter = allowedSenderNumber?.replace(/[^0-9]/g, '') || undefined;
      this._pendingWaits.set(waitId, {
        id: waitId,
        executionId,
        resolve,
        reject,
        timer,
        filter: normalizedFilter && normalizedFilter.length > 0 ? normalizedFilter : undefined,
        allowFromMe: !!allowFromMe,
      });
    });
  }

  /**
   * Wait for a REPLY to a specific message (one-shot).
   * @param {string} targetNumber conversation filter (digits; '' to allow any)
   * @param {string} quotedMessageId the message id replies must quote
   * @param {number} timeoutMs
   * @param {boolean} [allowFromMe]
   * @param {string} [executionId]
   * @returns {Promise<IncomingMessage>}
   */
  async waitForReply(targetNumber, quotedMessageId, timeoutMs, allowFromMe, executionId) {
    await this._ensureReady();
    if (!quotedMessageId) throw new Error('A message to reply-wait for is required');
    const normalizedFilter = targetNumber?.replace(/[^0-9]/g, '') || undefined;
    return new Promise((resolve, reject) => {
      const waitId = this._nextWaitId++;
      const timer = setTimeout(() => {
        if (this._pendingWaits.delete(waitId)) {
          reject(new Error(`WhatsApp reply wait timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this._pendingWaits.set(waitId, {
        id: waitId,
        executionId,
        resolve,
        reject,
        timer,
        filter: normalizedFilter && normalizedFilter.length > 0 ? normalizedFilter : undefined,
        allowFromMe: !!allowFromMe,
        quotedMessageId,
      });
    });
  }

  /** Cancel ALL active waits (used by disconnect/logout/stop-all). */
  cancelWait() {
    this._rejectWaits(() => true, 'Message wait cancelled');
  }

  /**
   * Cancel only the waits belonging to one run.
   * @param {string} executionId
   * @returns {number} how many were cancelled
   */
  cancelWaitsByExecution(executionId) {
    return this._rejectWaits((wait) => wait.executionId === executionId, 'Message wait cancelled');
  }

  /**
   * @param {(wait: any) => boolean} predicate
   * @param {string} reason
   * @returns {number}
   */
  _rejectWaits(predicate, reason) {
    let count = 0;
    for (const wait of [...this._pendingWaits.values()]) {
      if (!predicate(wait)) continue;
      this._pendingWaits.delete(wait.id);
      clearTimeout(wait.timer);
      wait.reject(new Error(reason));
      count++;
    }
    return count;
  }

  // ==========================================================================
  // OpenAI helpers (optional, best-effort)
  // ==========================================================================

  /** @returns {boolean} whether incoming audio should be transcribed */
  _shouldTranscribe() {
    if (!this._opts.openaiApiKey) return false;
    return this._opts.transcribeIncoming !== 'never';
  }

  /**
   * @param {import('./types.js').IncomingAudio} audio
   * @returns {Promise<string|null>}
   */
  async _safeTranscribe(audio) {
    const res = await transcribeAudio({
      buffer: audio.buffer,
      mimetype: audio.mimetype,
      filename: audio.filename,
      apiKey: this._opts.openaiApiKey,
      model: this._opts.sttModel,
    });
    if (res.ok && res.text) return res.text;
    if (!res.ok) this._emitLog('warn', `Transcription skipped: ${res.error}`);
    return null;
  }

  /**
   * @param {boolean | undefined} withVoice per-call override
   * @returns {boolean} whether to also send a TTS voice note for a text
   */
  _shouldSendVoice(withVoice) {
    const hasKey = !!this._opts.openaiApiKey;
    if (withVoice === false) return false;
    if (!hasKey) {
      if (withVoice === true) {
        this._emitLog('warn', 'withVoice requested but no OpenAI key configured — sending text only');
      }
      return false;
    }
    if (withVoice === true) return true;
    return this._opts.voiceReplies !== 'never'; // 'auto' | 'always' → on when key present
  }

  // ==========================================================================
  // Sending
  // ==========================================================================

  /**
   * Send a text message. When an OpenAI key is configured (and not disabled via
   * `withVoice: false` / `voiceReplies: 'never'`), ALSO sends a TTS voice note of
   * the text as a second message.
   *
   * @param {string} to destination number (digits incl. country code, no '+')
   * @param {string} text
   * @param {{ withVoice?: boolean, quotedMessageId?: string }} [opts]
   * @returns {Promise<SendTextResult>}
   */
  async sendText(to, text, opts = {}) {
    if (typeof text !== 'string' || !text) throw new Error('text is required for sendText');
    const textResult = await this._send(to, { contentType: 'text', text, quotedMessageId: opts.quotedMessageId });

    /** @type {SendResult|null} */
    let voiceResult = null;
    if (this._shouldSendVoice(opts.withVoice)) {
      try {
        voiceResult = await this._sendTtsVoice(to, text, opts.quotedMessageId);
      } catch (err) {
        this._emitLog('warn', 'TTS voice send failed (text was already sent)', err instanceof Error ? err.message : String(err));
        voiceResult = null;
      }
    }
    return { text: textResult, voice: voiceResult };
  }

  /**
   * Send an image.
   * @param {string} to
   * @param {MediaInput} image Buffer | filepath | { data, mimetype }
   * @param {{ caption?: string, quotedMessageId?: string }} [opts]
   * @returns {Promise<SendResult>}
   */
  async sendImage(to, image, opts = {}) {
    return this._send(to, {
      contentType: 'image',
      media: image,
      caption: opts.caption,
      quotedMessageId: opts.quotedMessageId,
    });
  }

  /**
   * Send audio (a voice note by default). The host's bytes are sent as-is (no
   * transcoding) — for a guaranteed voice-note bubble use ogg/opus.
   * @param {string} to
   * @param {MediaInput} audio Buffer | filepath | { data, mimetype }
   * @param {{ asVoiceNote?: boolean, quotedMessageId?: string }} [opts]
   * @returns {Promise<SendResult>}
   */
  async sendAudio(to, audio, opts = {}) {
    return this._send(to, {
      contentType: 'audio',
      media: audio,
      asVoiceNote: opts.asVoiceNote !== false,
      quotedMessageId: opts.quotedMessageId,
    });
  }

  /**
   * Synthesize `text` with OpenAI TTS and send it as a voice note (no text
   * message). Requires an OpenAI key.
   * @param {string} to
   * @param {string} text
   * @param {{ quotedMessageId?: string }} [opts]
   * @returns {Promise<SendResult>}
   */
  async sendVoice(to, text, opts = {}) {
    if (!this._opts.openaiApiKey) throw new Error('sendVoice requires an OpenAI API key (TTS)');
    return this._sendTtsVoice(to, text, opts.quotedMessageId);
  }

  /**
   * Send a sticker.
   * @param {string} to
   * @param {MediaInput} sticker
   * @param {{ quotedMessageId?: string }} [opts]
   * @returns {Promise<SendResult>}
   */
  async sendSticker(to, sticker, opts = {}) {
    return this._send(to, {
      contentType: 'sticker',
      media: sticker,
      sendMediaAsSticker: true,
      quotedMessageId: opts.quotedMessageId,
    });
  }

  /**
   * @param {string} to
   * @param {string} text
   * @param {string} [quotedMessageId]
   * @returns {Promise<SendResult>}
   */
  async _sendTtsVoice(to, text, quotedMessageId) {
    const tts = await textToSpeech({
      text,
      apiKey: this._opts.openaiApiKey,
      voice: this._opts.voice,
      model: this._opts.ttsModel,
      format: 'opus',
    });
    if (!tts.ok) throw new Error(tts.error || 'TTS failed');
    return this._send(to, {
      contentType: 'audio',
      media: { data: tts.buffer, mimetype: tts.mimetype, filename: 'voice.ogg' },
      asVoiceNote: true,
      quotedMessageId,
    });
  }

  /**
   * Core send: normalize number, validate registration, build content, send.
   * @param {string} to
   * @param {{ contentType: 'text'|'image'|'audio'|'sticker', text?: string, media?: MediaInput, caption?: string, asVoiceNote?: boolean, sendMediaAsSticker?: boolean, quotedMessageId?: string }} params
   * @returns {Promise<SendResult>}
   */
  async _send(to, params) {
    await this._ensureReady();

    const normalizedNumber = String(to || '').replace(/[^0-9]/g, '');
    if (!normalizedNumber) throw new Error('Target number is required');

    this._emitLog('info', `📤 Sending ${params.contentType} to ${normalizedNumber}...`);

    // Validate the number is registered (prevents "No LID for user" errors).
    const numberId = await this._client.getNumberId(normalizedNumber);
    if (!numberId) {
      throw new Error(`Number ${normalizedNumber} is not registered on WhatsApp`);
    }
    const chatId = numberId._serialized;

    /** @type {any} */
    const options = {};
    if (params.quotedMessageId) options.quotedMessageId = params.quotedMessageId;

    const { MessageMedia } = this._wwjs;
    let content;
    /** @type {'text'|'image'|'audio'|'sticker'} */
    let resultType;

    switch (params.contentType) {
      case 'text': {
        if (!params.text) throw new Error('Text content is required for text messages');
        content = params.text;
        resultType = 'text';
        break;
      }
      case 'image': {
        content = resolveMedia(MessageMedia, params.media, { defaultMimetype: 'image/jpeg', defaultFilename: 'image.jpg' });
        if (params.caption) options.caption = params.caption;
        resultType = 'image';
        break;
      }
      case 'audio': {
        content = resolveMedia(MessageMedia, params.media, { defaultMimetype: 'audio/ogg', defaultFilename: 'audio.ogg' });
        if (params.asVoiceNote) options.sendAudioAsVoice = true;
        resultType = 'audio';
        break;
      }
      case 'sticker': {
        content = resolveMedia(MessageMedia, params.media, { defaultMimetype: 'image/webp', defaultFilename: 'sticker.webp' });
        options.sendMediaAsSticker = true;
        resultType = 'sticker';
        break;
      }
      default:
        throw new Error(`Unsupported content type: ${params.contentType}`);
    }

    const sentMsg = await this._client.sendMessage(chatId, content, options);
    const sentId = sentMsg.id?._serialized || sentMsg.id?.id || String(sentMsg.id);
    this._emitLog('info', `✅ Message sent — id: ${sentId}`);

    return {
      messageId: sentId,
      to: normalizedNumber,
      chatId,
      type: resultType,
      timestampIso: new Date().toISOString(),
      quotedMessageId: params.quotedMessageId,
    };
  }

  // ==========================================================================
  // Reading (optional convenience, ported from source)
  // ==========================================================================

  /**
   * List the user's most-recent 1:1 chats.
   * @param {number} [limit=50]
   * @returns {Promise<RecentChat[]>}
   */
  async getRecentChats(limit = 50) {
    await this._ensureReady();
    const rawChats = await this._client.getChats();
    const recent = selectRecentOneToOneChats(rawChats, limit);
    return Promise.all(recent.map(async (c) => {
      const chatId = c?.id?._serialized || '';
      let number;
      try {
        number = await resolvePhoneFromId(this._client, chatId);
      } catch {
        number = extractPhoneFromId(chatId);
      }
      const lastMessage = c?.lastMessage;
      return {
        chatId,
        number,
        name: c?.name || number,
        timestamp: c?.timestamp || 0,
        unreadCount: c?.unreadCount || 0,
        lastMessagePreview: String(lastMessage?.body || '').slice(0, 80),
        lastMessageFromMe: !!lastMessage?.fromMe,
      };
    }));
  }

  /**
   * Read a conversation as ordered messages (oldest→newest). Audio is transcribed
   * (best-effort) when `transcribeAudio` is on and an OpenAI key is configured.
   * @param {string} targetNumber
   * @param {number} limit
   * @param {{ transcribeAudio?: boolean }} [options]
   * @returns {Promise<ConversationResult>}
   */
  async getConversation(targetNumber, limit, options = {}) {
    await this._ensureReady();
    const normalizedNumber = String(targetNumber || '').replace(/[^0-9]/g, '');
    if (!normalizedNumber) throw new Error('Target number is required');

    const shouldTranscribe = options.transcribeAudio !== false && this._shouldTranscribe();

    const numberId = await this._client.getNumberId(normalizedNumber);
    if (!numberId) throw new Error(`Number ${normalizedNumber} is not registered on WhatsApp`);
    const chatId = numberId._serialized;
    const clampedLimit = Math.max(1, Math.min(100, limit));

    let chat;
    try {
      chat = await this._client.getChatById(chatId);
    } catch (err) {
      throw new Error(`Could not resolve chat for number ${normalizedNumber}: ${err instanceof Error ? err.message : String(err)}`);
    }

    const contactName = chat?.name || '';
    const rawMessages = await chat.fetchMessages({ limit: clampedLimit });
    const sorted = [...rawMessages].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    const myNumber = getMyOwnNumber(this._client);

    const messages = [];
    for (const m of sorted) {
      const ts = m.timestamp ? new Date(m.timestamp * 1000) : new Date();
      const kind = mapMessageKind(m.type);

      let text = '';
      if (kind === 'text') {
        text = m.body || '';
      } else if (kind === 'audio' && shouldTranscribe && m.hasMedia) {
        try {
          const media = await m.downloadMedia();
          if (media?.data) {
            const res = await transcribeAudio({
              buffer: Buffer.from(media.data, 'base64'),
              mimetype: media.mimetype,
              filename: `audio.${mimeToAudioExt(media.mimetype)}`,
              apiKey: this._opts.openaiApiKey,
              model: this._opts.sttModel,
            });
            if (res.ok && res.text) text = res.text;
          }
        } catch (err) {
          this._emitLog('warn', 'Audio transcription failed', err instanceof Error ? err.message : String(err));
        }
      }

      messages.push({
        messageId: m.id?._serialized || m.id?.id || String(m.id),
        timestampIso: ts.toISOString(),
        date: ts.toISOString().split('T')[0],
        time: ts.toISOString().split('T')[1].split('.')[0],
        senderNumber: m.fromMe ? (myNumber || '') : normalizedNumber,
        senderName: m.fromMe ? '' : contactName,
        fromMe: !!m.fromMe,
        kind,
        text,
      });
    }

    return { targetNumber: normalizedNumber, messageCount: messages.length, messages };
  }
}

export { CHROMIUM_LOCK_FILES };
