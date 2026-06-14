/**
 * Optional OpenAI integration: Whisper speech-to-text (incoming audio) and TTS
 * text-to-speech (outgoing voice notes). Uses Node's global `fetch`/`FormData`/
 * `Blob` (Node >= 18) — NO `openai` SDK dependency.
 *
 * Both functions are best-effort and NEVER throw: they return a result object so
 * callers can fall back gracefully (relay raw audio / send text only).
 *
 * @module openai
 */

const OPENAI_BASE = 'https://api.openai.com/v1';

/**
 * Transcribes audio via the OpenAI Whisper API.
 *
 * @param {object} params
 * @param {Buffer} params.buffer raw audio bytes
 * @param {string} [params.mimetype] e.g. "audio/ogg; codecs=opus"
 * @param {string} [params.filename] e.g. "audio.ogg"
 * @param {string} params.apiKey OpenAI API key
 * @param {string} [params.model] default "whisper-1"
 * @param {string} [params.language] ISO-639-1 hint (optional)
 * @param {string} [params.prompt] biasing prompt (optional)
 * @returns {Promise<{ ok: boolean, text?: string, language?: string, duration?: number, error?: string }>}
 */
export async function transcribeAudio({ buffer, mimetype, filename, apiKey, model = 'whisper-1', language, prompt } = {}) {
  try {
    if (!apiKey) return { ok: false, error: 'No OpenAI API key configured' };
    if (!buffer || !buffer.length) return { ok: false, error: 'Empty audio buffer' };

    const baseMime = String(mimetype || 'audio/ogg').split(';')[0];
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: baseMime }), filename || 'audio.ogg');
    form.append('model', model);
    if (language) form.append('language', language);
    if (prompt) form.append('prompt', prompt);

    const resp = await fetch(`${OPENAI_BASE}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return { ok: false, error: `OpenAI Whisper ${resp.status}: ${errText}` };
    }

    const data = await resp.json();
    return { ok: true, text: (data.text || '').trim(), language: data.language, duration: data.duration };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** @type {Record<string, string>} */
const FORMAT_MIME = {
  opus: 'audio/ogg; codecs=opus',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  pcm: 'audio/pcm',
};

/**
 * Synthesizes speech via the OpenAI TTS API. Defaults to `opus`, which yields an
 * Ogg/Opus stream — exactly what a WhatsApp voice note (PTT) needs, so no ffmpeg
 * transcoding is required.
 *
 * @param {object} params
 * @param {string} params.text text to speak
 * @param {string} params.apiKey OpenAI API key
 * @param {string} [params.voice] default "alloy"
 * @param {string} [params.model] default "gpt-4o-mini-tts"
 * @param {'opus'|'mp3'|'aac'|'flac'|'wav'|'pcm'} [params.format] default "opus"
 * @returns {Promise<{ ok: boolean, buffer?: Buffer, mimetype?: string, format?: string, error?: string }>}
 */
export async function textToSpeech({ text, apiKey, voice = 'alloy', model = 'gpt-4o-mini-tts', format = 'opus' } = {}) {
  try {
    if (!apiKey) return { ok: false, error: 'No OpenAI API key configured' };
    if (!text || !String(text).trim()) return { ok: false, error: 'No text to synthesize' };

    const resp = await fetch(`${OPENAI_BASE}/audio/speech`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model, voice, input: String(text), response_format: format }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return { ok: false, error: `OpenAI TTS ${resp.status}: ${errText}` };
    }

    const arrayBuf = await resp.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    const mimetype = FORMAT_MIME[format] || 'application/octet-stream';
    return { ok: true, buffer, mimetype, format };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
